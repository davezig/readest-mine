import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useEnv } from '@/context/EnvContext';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { getBookProgress, useBookProgress } from '@/store/readerProgressStore';
import { FURTHEST_DWELL_MS, countsAsReading } from '@/services/sync/file/furthest';
import { defaultDeviceName, needsSyncChoice } from '@/services/sync/file/conflict';
import { configChanged, mergeRemoteConfigs, progressFraction } from '@/services/sync/file/merge';
import {
  buildDeviceRecord,
  mergeDeviceLists,
  type DeviceRecord,
} from '@/services/sync/file/devices';
import { getOSPlatform } from '@/utils/misc';
import { useSettingsStore } from '@/store/settingsStore';
import { useQuotaStats } from '@/hooks/useQuotaStats';
import { useTranslation } from '@/hooks/useTranslation';
import { debounce } from '@/utils/debounce';
import { eventDispatcher } from '@/utils/event';
import { pickNewerTTSRoles } from '@/utils/ttsRoles';
import { pickNewerUserStylesheets } from '@/utils/userStylesheets';
import { isFirstOpenPage } from '@/utils/positionTime';
import { FIXED_LAYOUT_FORMATS, type BookConfig, type BookNote } from '@/types/book';
import { getCFIFromXPointer, getXPointerFromCFI } from '@/utils/xcfi';
import { recordFlow } from '@/services/sync/dataFlow/log';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { lacksArticle } from '@/services/rss/feedReader';
import { awaitsFeedUpdate, showFeedUpdate } from '../utils/feedUpdate';
import { FileSyncEngine, type PairingOptions } from '@/services/sync/file/engine';
import { computeContentFingerprint } from '@/services/sync/file/pairing';
import type { RemoteBookConfig } from '@/services/sync/file/wire';
import { FileSyncError } from '@/services/sync/file/provider';
import { createAppLocalStore } from '@/services/sync/file/appLocalStore';
import {
  createFileSyncProvider,
  type FileSyncBackendKind,
} from '@/services/sync/file/providerRegistry';
import { canBackendRun } from '@/services/sync/file/runLibrarySync';
import {
  getActiveFileSyncBackends,
  settingsKeyForBackend,
} from '@/services/sync/cloudSyncProvider';
import { removeBookNoteOverlays } from '../utils/annotatorUtil';
import { useWindowActiveChanged } from './useWindowActiveChanged';

/**
 * Per-book file-sync hook — drives EVERY enabled third-party backend at once.
 *
 * Cloud sync providers are independently selectable (#5062): several
 * third-party backends (WebDAV, Google Drive, S3, OneDrive) can mirror a
 * book's progress and annotations in parallel, alongside (or instead of)
 * Readest Cloud, whose native progress sync is `useProgressSync`'s job, not
 * this hook's, and runs independently.
 *
 * The hook is called exactly once per book (React forbids a variable hook
 * count), so every scalar the single-backend version used to hold —
 * `activeKind`, `providerSettings`, `engineKey`, `isReady`, `allowPush` /
 * `allowPull`, and the per-book locks (`fileSyncedRef`, `coverSyncedRef`) —
 * is a per-backend collection here, and the four sync operations (push
 * config, pull config, push book file, push cover) loop over the enabled
 * backends instead of touching one.
 *
 * Failure isolation: one backend throwing must not stop the others from
 * pushing or pulling — redundancy is worthless if a dead mirror takes the
 * live one down with it. Every per-backend operation is wrapped in its own
 * try/catch.
 *
 * Remote configs are merged in backend order against the current reader
 * config after the last asynchronous read.
 *
 * Energy budget — these constants are deliberately tuned for mobile:
 *   - Push debounce: 5 s. Long enough to collapse a swipe burst into one PUT,
 *     short enough that an ordinary page-turn cadence (well over 5 s per page)
 *     still publishes each position instead of resetting the timer forever.
 *   - Pull cooldown: 60 s. Window focus shouldn't trigger a fresh fetch on every
 *     alt-tab; once a minute is plenty for cross-device drift.
 *   - Open-pull skip: 30 s. Quickly closing/reopening a book shouldn't re-fetch
 *     the same config that's already current in memory.
 *
 * Strategy semantics — same vocabulary as KOSync, evaluated per backend:
 *   - 'silent' (default): always push and always pull, latest writer wins
 *   - 'send':   push only, never pull (this device feeds others)
 *   - 'receive': pull only, never push (this device follows others)
 *   - 'prompt': not implemented — falls back to 'silent'
 */

/**
 * Debounce window for auto-push triggered by progress / booknote churn.
 *
 * Trailing-only: every page turn restarts the timer, so the window is the
 * longest a position can sit unpublished during a reading pause. At 15 s a
 * steady reader kept resetting it and their position reached the other device
 * minutes late, or not until the book was closed (#5883). 5 s matches KOSync's
 * push debounce and sits between Readest Cloud's 3 s and the old value.
 */
const PUSH_DEBOUNCE_MS = 5_000;
/** Minimum gap between automatic pulls (e.g. window-focus, open-book). */
const PULL_COOLDOWN_MS = 60_000;
/**
 * If this hook ran a successful pull less than this long ago for the current
 * book, skip the open-book pull entirely. `lastPulledAtRef` is instance state,
 * so close-then-reopen resets it; the skip only fires on re-runs within one hook
 * lifetime (navigating between books, or progress arriving in two ticks).
 */
const OPEN_PULL_SKIP_MS = 30_000;
/**
 * Fork: a location change inside this window after the first one is the view
 * settling on open (layout, fonts), not a page turn.
 */
const OPEN_SETTLE_MS = 2_000;
/**
 * Fork: a location change inside this window after a pulled position is applied
 * is the view landing on that position, not a page turn.
 */
const REMOTE_MOVE_QUIET_MS = 3_000;

/**
 * Whether a pull actually landed a remote reading position: the merged
 * location exists and differs from what this device already had. Drives the
 * same top-right "Reading Progress Synced" hint the native cloud sync shows,
 * so WebDAV / Google Drive give equal feedback.
 */
export const remoteProgressApplied = (
  localLocation: string | null | undefined,
  mergedLocation: string | null | undefined,
): boolean => !!mergedLocation && mergedLocation !== localLocation;

/** What the sync-choice dialog needs to know about a held remote position. */
export interface SyncConflict {
  /** The other device's name, when it sent one. */
  deviceName?: string;
  localFraction: number;
  remoteFraction: number;
  /** The furthest place read, when one is recorded. */
  furthestFraction?: number;
}

/** The devices reading this book, for the reader menu's Devices list. */
export interface DeviceList {
  loading: boolean;
  failed?: boolean;
  devices: DeviceRecord[];
  /** Which row is this device. */
  thisDeviceId: string;
}

export type SyncChoice = 'remote' | 'stay' | 'furthest';

/** The remote position set aside while the reader decides. */
interface HeldPosition {
  location?: string;
  progress?: BookConfig['progress'];
  xpointer?: string;
  clock: number;
}

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A book's config file carries its progress and notes together, so one sync
// is one entry, shown as progress unless this backend syncs notes alone.
const flowOf = (connector: FileSyncBackendKind, wantProgress: boolean) =>
  ({ connector, kind: wantProgress ? 'progress' : 'notes' }) as const;

export const useFileSync = (bookKey: string) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const getViewsById = useReaderStore((s) => s.getViewsById);
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setViewSettings = useReaderStore((s) => s.setViewSettings);
  const stylesheetsUpdatedAt = useReaderStore(
    (s) => s.getViewSettings(bookKey)?.userStylesheetsUpdatedAt,
  );
  const ttsRolesUpdatedAt = useReaderStore((s) => s.getViewSettings(bookKey)?.ttsRoles?.updatedAt);
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  // Reactive: triggers the auto-push effect on page turns.
  const progress = useBookProgress(bookKey);
  const deviceName = settings.deviceName?.trim() || defaultDeviceName(getOSPlatform());
  /** Fork: a pulled position waiting on the reader's choice, and what it would change. */
  const [syncConflict, setSyncConflict] = useState<SyncConflict | null>(null);
  const heldPositionRef = useRef<HeldPosition | null>(null);
  /** Fork: the Devices list, while it is open. */
  const [deviceList, setDeviceList] = useState<DeviceList | null>(null);

  const { userProfilePlan } = useQuotaStats();
  // Every enabled third-party backend syncs this book in parallel (#5062);
  // Readest Cloud's native progress sync is useProgressSync's job, not this
  // hook's, and runs independently.
  const activeKinds = useMemo(
    () => getActiveFileSyncBackends(settings, userProfilePlan ?? 'free'),
    [settings, userProfilePlan],
  );

  /** Flips true on the first local change after a push, false right before each push. */
  const dirtyRef = useRef(false);
  /** Last successful pull timestamp; gates window-focus and open-book pulls. */
  const lastPulledAtRef = useRef(0);
  const hasPulledOnce = useRef(false);
  /** Fork: the previous location, to tell a page turn from the first one on open. */
  const previousLocationRef = useRef<string | undefined>(undefined);
  /** Fork: location changes before this time are not page turns. */
  const notReadingUntilRef = useRef(0);
  /** Fork: the fraction at the previous location, to tell page turning from a jump. */
  const previousFractionRef = useRef<number | undefined>(undefined);
  /** Fork: the pending "read it long enough" timer for the furthest place. */
  const furthestTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Fork: the latest progress, for handlers that outlive a render. */
  const latestProgressRef = useRef(progress);
  latestProgressRef.current = progress;
  /** Engines whose config is merged here; another server makes another engine. */
  const pulledRef = useRef(new WeakSet<FileSyncEngine>());
  /** Backends whose book binary this instance already pushed. */
  const fileSyncedRef = useRef(new Set<FileSyncBackendKind>());
  /** Backends whose cover this instance already pushed. */
  const coverSyncedRef = useRef(new Set<FileSyncBackendKind>());
  /**
   * One-shot guard PER BACKEND so an expired session toasts once, not on
   * every page-turn — a `Set` rather than a single boolean, because one
   * backend can be healthy while a sibling's session is expired, and each
   * must be notified (and re-armed) independently.
   */
  const authNotifiedRef = useRef(new Set<FileSyncBackendKind>());

  // Switching the enabled backend SET mid-session resets the per-book locks so
  // newly-active backends do a fresh pull-on-open and re-check file/cover.
  const activeKindsKey = activeKinds.join(',');
  useEffect(() => {
    hasPulledOnce.current = false;
    fileSyncedRef.current.clear();
    coverSyncedRef.current.clear();
    lastPulledAtRef.current = 0;
    dirtyRef.current = false;
    authNotifiedRef.current.clear();
  }, [activeKindsKey]);

  // Per-backend settings slice + strategy helpers, replacing the old single
  // `providerSettings` / `allowPush` / `allowPull`.
  const sliceFor = useCallback(
    (kind: FileSyncBackendKind) => settings[settingsKeyForBackend(kind)],
    [settings],
  );
  const allowsPush = useCallback(
    (kind: FileSyncBackendKind) => (sliceFor(kind)?.strategy ?? 'silent') !== 'receive',
    [sliceFor],
  );
  const allowsPull = useCallback(
    (kind: FileSyncBackendKind) => (sliceFor(kind)?.strategy ?? 'silent') !== 'send',
    [sliceFor],
  );

  /**
   * Fork: paired-copy options for this book on one backend, or undefined when
   * pairing is off or the book can't be fingerprinted (not an EPUB, no
   * metaHash, unknown chapter sizes). See services/sync/file/pairing.ts.
   */
  const pairingFor = useCallback(
    (kind: FileSyncBackendKind): PairingOptions | undefined => {
      if (sliceFor(kind)?.pairCopies === false) return undefined;
      const bookData = getBookData(bookKey);
      const book = bookData?.book;
      if (!book || book.format !== 'EPUB' || !book.metaHash) return undefined;
      const contentFingerprint = computeContentFingerprint(bookData?.bookDoc?.sections);
      return contentFingerprint ? { contentFingerprint } : undefined;
    },
    [sliceFor, getBookData, bookKey],
  );

  /**
   * Fork: the config to push, with `xpointer` (KOReader's form of the
   * position) converted from the current location, so the koplugin can read
   * a position Readest wrote. The stored xpointer may be one KOReader sent
   * earlier, so it's never pushed as is: if the conversion fails, the push
   * carries '' (which KOReader skips) beside the location.
   */
  const withCurrentXPointer = useCallback(
    async (config: BookConfig): Promise<BookConfig> => {
      const bookData = getBookData(bookKey);
      const book = bookData?.book;
      if (!book || !config.location || FIXED_LAYOUT_FORMATS.has(book.format)) {
        return { ...config, xpointer: '' };
      }
      try {
        const view = getView(bookKey);
        const contents = view?.renderer.getContents() ?? [];
        const primaryIndex = view?.renderer.primaryIndex;
        const content = contents.find((x) => x.index === primaryIndex) ?? contents[0];
        const { xpointer } = await getXPointerFromCFI(
          config.location,
          content?.doc,
          content?.index || 0,
          bookData?.bookDoc ?? undefined,
          book.format,
        );
        return { ...config, xpointer };
      } catch (e) {
        console.warn('file sync: CFI to XPointer failed', e);
        return { ...config, xpointer: '' };
      }
    },
    [bookKey, getBookData, getView],
  );

  /** Fork: the CFI of a KOReader xpointer in the open book, or null. */
  const cfiFromXPointer = useCallback(
    async (xpointer: string): Promise<string | null> => {
      const bookData = getBookData(bookKey);
      if (!bookData?.book || !bookData.bookDoc || FIXED_LAYOUT_FORMATS.has(bookData.book.format)) {
        return null;
      }
      try {
        const view = getView(bookKey);
        const contents = view?.renderer.getContents() ?? [];
        const primaryIndex = view?.renderer.primaryIndex;
        const content = contents.find((x) => x.index === primaryIndex) ?? contents[0];
        const cfi = await getCFIFromXPointer(
          xpointer,
          content?.doc,
          content?.index,
          bookData.bookDoc,
        );
        return cfi || null;
      } catch (e) {
        console.warn('file sync: XPointer to CFI failed', e);
        return null;
      }
    },
    [bookKey, getBookData, getView],
  );

  // Read latest settings from the store (not the closure) when patching a
  // backend's slice: pull → push can fire back-to-back when a book opens, and
  // a closure-based merge could clobber a sibling write.
  const ensureDeviceId = useCallback(
    (kind: FileSyncBackendKind): string => {
      const latest = useSettingsStore.getState().settings;
      const key = settingsKeyForBackend(kind);
      let id = latest[key]?.deviceId;
      if (!id) {
        id = uuidv4();
        const next = { ...latest, [key]: { ...latest[key], deviceId: id } };
        setSettings(next);
        saveSettings(envConfig, next);
      }
      return id;
    },
    [envConfig, setSettings, saveSettings],
  );

  /**
   * Fork: the one id this device is known by in the Devices list, whichever
   * backend it syncs through. The per-backend ids stay as they were.
   */
  const deviceIdFor = useCallback(
    (kind: FileSyncBackendKind) => settings.replicaDeviceId || ensureDeviceId(kind),
    [settings.replicaDeviceId, ensureDeviceId],
  );

  /**
   * Stamp `lastSyncedAt` for every kind in `kinds` in ONE settings write —
   * looping backends through the single-kind version would persist the whole
   * settings file once per backend, and with 4 enabled backends that is 4
   * full writes per push cycle (every `PUSH_DEBOUNCE_MS` while reading) where
   * the single-backend original did 1. Reads the latest settings from the
   * store (not a closure) because pull and push can fire back-to-back on
   * book open, and a closure-based merge would clobber a sibling write.
   */
  const updateLastSyncedAt = useCallback(
    async (kinds: FileSyncBackendKind[], ts: number) => {
      if (kinds.length === 0) return;
      let next = useSettingsStore.getState().settings;
      for (const kind of kinds) {
        // A switch (rather than a generically-keyed write) keeps each
        // branch's settings slice type intact; `next[key] = { ...slice, ts }`
        // does not typecheck when `key` is a union of literal keys.
        switch (kind) {
          case 'webdav':
            next = { ...next, webdav: { ...next.webdav, lastSyncedAt: ts } };
            break;
          case 'gdrive':
            next = { ...next, googleDrive: { ...next.googleDrive, lastSyncedAt: ts } };
            break;
          case 's3':
            next = { ...next, s3: { ...next.s3, lastSyncedAt: ts } };
            break;
          case 'onedrive':
            next = { ...next, onedrive: { ...next.onedrive, lastSyncedAt: ts } };
            break;
          case 'icloud':
            next = { ...next, icloud: { ...next.icloud, lastSyncedAt: ts } };
            break;
          case 'dropbox':
            next = { ...next, dropbox: { ...next.dropbox, lastSyncedAt: ts } };
            break;
        }
      }
      setSettings(next);
      await saveSettings(envConfig, next);
    },
    [envConfig, setSettings, saveSettings],
  );

  // The engine list is built asynchronously: Google Drive probes the OS
  // keychain to assemble its token store. Keyed on the connection-relevant
  // settings (not the whole settings object) so a `lastSyncedAt` write doesn't
  // rebuild it — which for Drive would re-probe the keychain on every push.
  const engineKey = useMemo(() => {
    const w = settings.webdav;
    const c = settings.s3;
    return [
      activeKindsKey,
      `webdav:${w?.serverUrl}:${w?.username}:${w?.password}:${w?.rootPath}`,
      `gdrive:${settings.googleDrive?.enabled}`,
      `s3:${c?.endpoint}:${c?.region}:${c?.bucket}:${c?.accessKeyId}:${c?.secretAccessKey}`,
      `onedrive:${settings.onedrive?.enabled}`,
      `dropbox:${settings.dropbox?.enabled}`,
    ].join('|');
  }, [
    activeKindsKey,
    settings.webdav,
    settings.googleDrive,
    settings.s3,
    settings.onedrive,
    settings.dropbox,
  ]);

  const [engines, setEngines] = useState<
    Array<{ kind: FileSyncBackendKind; engine: FileSyncEngine }>
  >([]);
  useEffect(() => {
    let cancelled = false;
    setEngines([]);
    if (!appService || activeKinds.length === 0) return;
    (async () => {
      const current = useSettingsStore.getState().settings;
      const built: Array<{ kind: FileSyncBackendKind; engine: FileSyncEngine }> = [];
      for (const kind of activeKinds) {
        // Same transport gate the library pass uses — an expired web Drive token
        // would otherwise abort every push and pull with a terminal AUTH_FAILED.
        if (!canBackendRun(kind)) continue;
        const provider = await createFileSyncProvider(kind, current);
        if (!provider) continue;
        const store = createAppLocalStore({ appService, settings: current, envConfig });
        built.push({ kind, engine: new FileSyncEngine(provider, store) });
      }
      if (!cancelled) setEngines(built);
    })();
    return () => {
      cancelled = true;
    };
    // `engineKey` captures the connection-relevant settings; the rest is read
    // fresh inside the effect so unrelated settings writes don't rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineKey, appService, envConfig]);

  const isReady = engines.length > 0;

  /**
   * Notify (once) that a backend's session expired so the user knows to
   * reconnect — a single top-right reader `hint` (same affordance as the
   * native "Reading Progress Synced" hint), NOT a per-failure error toast.
   * Reset on a successful sync / backend-set change.
   */
  const notifyAuthExpiredOnce = useCallback(
    (kind: FileSyncBackendKind) => {
      if (authNotifiedRef.current.has(kind)) return;
      authNotifiedRef.current.add(kind);
      eventDispatcher.dispatch('hint', {
        bookKey,
        timeout: 5000,
        message:
          kind === 'gdrive' ? _('Google Drive session expired') : _('Cloud sync session expired'),
      });
    },
    [bookKey, _],
  );

  /** Map a sync error: surface an expired session once, log everything. */
  const handleSyncError = useCallback(
    (kind: FileSyncBackendKind, label: string, e: unknown) => {
      if (e instanceof FileSyncError && e.code === 'AUTH_FAILED') notifyAuthExpiredOnce(kind);
      console.warn(label, kind, e);
    },
    [notifyAuthExpiredOnce],
  );

  /**
   * Push the latest config (progress + booknotes) to every backend that
   * allows it. One backend failing must not stop the others.
   */
  const pushNow = useCallback(async () => {
    if (!isReady) return;
    if (useReaderStore.getState().getViewState(bookKey)?.previewMode) return;
    const book = getBookData(bookKey)?.book;
    if (!book) return;

    const pushedKinds: FileSyncBackendKind[] = [];
    let isWaiting = false;
    for (const { kind, engine } of engines) {
      if (!allowsPush(kind)) continue;
      const ps = sliceFor(kind);
      const wantProgress = ps?.syncProgress ?? true;
      const wantNotes = ps?.syncNotes ?? true;
      if (!wantProgress && !wantNotes) continue;
      // Read per backend: a pull can merge a place while another upload runs.
      const storedConfig = getConfig(bookKey);
      if (!storedConfig) break;
      // It would go over a place there that couldn't be read.
      if (allowsPull(kind) && !pulledRef.current.has(engine) && isFirstOpenPage(storedConfig)) {
        isWaiting = true;
        continue;
      }
      const config = await withCurrentXPointer(storedConfig);
      try {
        await engine.pushBookConfig(book, config, ensureDeviceId(kind), {
          blind: !allowsPull(kind),
          deviceName,
        });
        recordFlow({ ...flowOf(kind, wantProgress), direction: 'push', bookTitle: book.title });
        // Fork: publish this copy's pointer so paired copies can find it. Its
        // failure must not count as a failed progress push.
        const pairing = pairingFor(kind);
        if (pairing) {
          try {
            await engine.pushPairEntry(book, pairing);
          } catch (e) {
            console.warn('file sync pair pointer push failed', kind, e);
          }
        }
        // Fork: publish where this device is, for the Devices list. Best
        // effort, like the pair pointer.
        try {
          const record = buildDeviceRecord(deviceIdFor(kind), deviceName, config);
          if (record) await engine.pushDeviceRecord(book, record);
        } catch (e) {
          console.warn('file sync device record push failed', kind, e);
        }
        // This backend's session is proven live — clear its own expired-auth
        // notice without touching a sibling's (still-expired) one.
        authNotifiedRef.current.delete(kind);
        pushedKinds.push(kind);
      } catch (e) {
        recordFlow({
          ...flowOf(kind, wantProgress),
          direction: 'push',
          bookTitle: book.title,
          error: describeError(e),
        });
        handleSyncError(kind, 'file sync push failed', e);
      }
    }
    if (pushedKinds.length > 0) {
      dirtyRef.current = isWaiting;
      await updateLastSyncedAt(pushedKinds, Date.now());
    }
  }, [
    isReady,
    bookKey,
    engines,
    getConfig,
    getBookData,
    withCurrentXPointer,
    allowsPush,
    allowsPull,
    sliceFor,
    pairingFor,
    ensureDeviceId,
    deviceIdFor,
    deviceName,
    updateLastSyncedAt,
    handleSyncError,
  ]);

  /**
   * Upload the book binary to every backend with syncBooks on. Cheap on the
   * steady state (a single HEAD per book per backend per session); re-runs
   * within the same instance no-op via `fileSyncedRef`.
   */
  const pushBookFileNow = useCallback(async () => {
    if (!isReady) return;
    const book = getBookData(bookKey)?.book;
    if (!book) return;
    const uploadedKinds: FileSyncBackendKind[] = [];
    for (const { kind, engine } of engines) {
      if (!allowsPush(kind)) continue;
      if (!(sliceFor(kind)?.syncBooks ?? false)) continue;
      if (fileSyncedRef.current.has(kind)) continue;
      fileSyncedRef.current.add(kind);
      try {
        const result = await engine.pushBookFile(book);
        if (result.uploaded) uploadedKinds.push(kind);
        recordFlow({
          connector: kind,
          direction: 'push',
          kind: 'books',
          bookTitle: book.title,
          count: result.uploaded ? 1 : 0,
        });
      } catch (e) {
        // Reset this backend's lock so a later trigger retries it.
        fileSyncedRef.current.delete(kind);
        recordFlow({
          connector: kind,
          direction: 'push',
          kind: 'books',
          bookTitle: book.title,
          error: describeError(e),
        });
        handleSyncError(kind, 'file sync book push failed', e);
      }
    }
    if (uploadedKinds.length > 0) await updateLastSyncedAt(uploadedKinds, Date.now());
  }, [
    isReady,
    engines,
    bookKey,
    getBookData,
    allowsPush,
    sliceFor,
    updateLastSyncedAt,
    handleSyncError,
  ]);

  /**
   * Push the local cover image to every backend, independent of `syncBooks` —
   * covers are part of the book's metadata and the receiving device can't
   * regenerate them without the book bytes. Best-effort: a missing local
   * cover silently no-ops.
   */
  const pushBookCoverNow = useCallback(async () => {
    if (!isReady) return;
    const book = getBookData(bookKey)?.book;
    if (!book) return;
    for (const { kind, engine } of engines) {
      if (!allowsPush(kind)) continue;
      if (coverSyncedRef.current.has(kind)) continue;
      coverSyncedRef.current.add(kind);
      try {
        await engine.pushBookCover(book);
      } catch (e) {
        coverSyncedRef.current.delete(kind);
        handleSyncError(kind, 'file sync cover push failed', e);
      }
    }
  }, [isReady, engines, bookKey, getBookData, allowsPush, handleSyncError]);

  /**
   * Download every enabled backend's config, then merge against the current
   * store. Reading progress, annotations and settings can change while any
   * of the providers or the sync timestamp save is in flight.
   */
  const pullNow = useCallback(async (): Promise<boolean> => {
    if (!isReady) return false;
    const book = getBookData(bookKey)?.book;
    if (!book || !getConfig(bookKey)) return false;

    const bookDoc = isFeedBook(book) ? getBookData(bookKey)?.bookDoc : undefined;
    const isMissing = (location?: string) =>
      !!bookDoc && !!location && lacksArticle(bookDoc, location);
    const reportPullError = (kind: FileSyncBackendKind, wantProgress: boolean, error: unknown) => {
      recordFlow({
        ...flowOf(kind, wantProgress),
        direction: 'pull',
        bookTitle: book.title,
        error: describeError(error),
      });
      handleSyncError(kind, 'file sync pull failed', error);
    };
    const pulled: {
      kind: FileSyncBackendKind;
      engine: FileSyncEngine;
      wantProgress: boolean;
      wantNotes: boolean;
      remotes: RemoteBookConfig[];
    }[] = [];
    for (const { kind, engine } of engines) {
      if (!allowsPull(kind)) continue;
      const ps = sliceFor(kind);
      const wantProgress = ps?.syncProgress ?? true;
      const wantNotes = ps?.syncNotes ?? true;
      if (!wantProgress && !wantNotes) continue;
      try {
        const own = await engine.readBookConfig(book);
        // Fork: paired copies merge after this file's own config.
        const pairing = pairingFor(kind);
        const paired = pairing ? await engine.pullPairedConfigs(book, pairing) : [];
        const remotes = own ? [own, ...paired] : paired;
        lastPulledAtRef.current = Date.now();
        authNotifiedRef.current.delete(kind);
        pulled.push({ kind, engine, wantProgress, wantNotes, remotes });
      } catch (error) {
        reportPullError(kind, wantProgress, error);
      }
    }

    if (pulled.length)
      await updateLastSyncedAt(
        pulled.map(({ kind }) => kind),
        Date.now(),
      );
    // Every merge runs against the config as it is now, after the last read.
    const mergeAll = (start: BookConfig) => {
      let working = start;
      let applied = false;
      let mergedNotes: BookNote[] | undefined;
      let remoteXPointer: string | undefined;
      let remoteDeviceName: string | undefined;
      const changedKinds = new Set<FileSyncBackendKind>();
      const errors = new Map<FileSyncBackendKind, unknown>();
      for (const { kind, wantProgress, wantNotes, remotes } of pulled) {
        if (remotes.length === 0) continue;
        const before = working;
        try {
          const result = mergeRemoteConfigs(before, remotes);
          const merged = result.config;
          // Mask opt-outs before the next backend can inherit their data.
          if (!wantProgress) {
            merged.progress = before.progress;
            merged.location = before.location;
            merged.xpointer = before.xpointer;
            merged.progressUpdatedAt = before.progressUpdatedAt;
          } else if (
            result.remoteXPointer ||
            merged.location !== before.location ||
            merged.progressUpdatedAt !== before.progressUpdatedAt
          ) {
            // This backend's position is the newest so far.
            remoteXPointer = result.remoteXPointer;
            remoteDeviceName = result.remoteDeviceName;
          }
          if (wantNotes) mergedNotes = result.notes;
          else merged.booknotes = before.booknotes;
          working = merged;
          applied = true;
          if (configChanged(before, working) || (wantProgress && result.remoteXPointer)) {
            changedKinds.add(kind);
          }
        } catch (error) {
          errors.set(kind, error);
        }
      }
      return {
        working,
        applied,
        mergedNotes,
        remoteXPointer,
        remoteDeviceName,
        changedKinds,
        errors,
      };
    };

    let config = getConfig(bookKey);
    if (!config) return false;
    let result = mergeAll(config);
    // Fork: KOReader wrote the newest position as an xpointer only; turn it
    // into a CFI here, where the book is open. That takes time in which the
    // reader can turn a page, so merge again after it.
    const xpointer = result.remoteXPointer;
    const cfi = xpointer ? await cfiFromXPointer(xpointer) : null;
    if (xpointer) {
      config = getConfig(bookKey);
      if (!config) return false;
      result = mergeAll(config);
    }
    for (const { kind, engine, wantProgress } of pulled) {
      if (result.errors.has(kind)) {
        reportPullError(kind, wantProgress, result.errors.get(kind));
        continue;
      }
      pulledRef.current.add(engine);
      recordFlow({
        ...flowOf(kind, wantProgress),
        direction: 'pull',
        bookTitle: book.title,
        count: result.changedKinds.has(kind) ? 1 : 0,
      });
    }
    if (!result.applied) return false;
    let { working } = result;
    const { mergedNotes, remoteDeviceName } = result;
    if (result.remoteXPointer) {
      if (cfi) {
        working = { ...working, location: cfi };
      } else {
        // Keep this device's position rather than a page number from KOReader's
        // own pagination, which would land in the wrong place.
        working = { ...working, location: config.location, progress: config.progress };
        eventDispatcher.dispatch('hint', { bookKey, message: _('Sync failed') });
      }
    }

    // Fork: a position that would surprise the reader is set aside and offered
    // as a choice. One they already turned down (same remote clock) is held
    // back silently; a newer one from the other device asks again.
    let conflict: SyncConflict | null = null;
    let held: HeldPosition | null = null;
    if (remoteProgressApplied(config.location, working.location) && !isMissing(working.location)) {
      const localFraction = progressFraction(config.progress);
      const remoteFraction = progressFraction(working.progress);
      if (remoteFraction !== undefined && needsSyncChoice(localFraction, remoteFraction)) {
        const clock = working.progressUpdatedAt ?? 0;
        held = {
          location: working.location,
          progress: working.progress,
          xpointer: working.xpointer,
          clock,
        };
        working = {
          ...working,
          location: config.location,
          progress: config.progress,
          xpointer: config.xpointer,
          progressUpdatedAt: config.progressUpdatedAt,
        };
        if (config.declinedRemoteClock !== clock) {
          conflict = {
            deviceName: remoteDeviceName,
            localFraction: localFraction ?? 0,
            remoteFraction,
            furthestFraction: working.furthest?.fraction,
          };
        } else {
          held = null;
        }
      }
    }

    // Surface merged notes through the live view so highlights re-appear /
    // disappear without waiting for the next render pass. `mergedNotes` is
    // only ever set from a backend that wanted notes, so this already
    // reflects the notes that actually landed in `working`.
    if (mergedNotes) {
      const view = getView(bookKey);
      const previousById = new Map((config.booknotes ?? []).map((n) => [n.id, n]));
      for (const note of mergedNotes) {
        const prev = previousById.get(note.id);
        if (note.type === 'annotation' && note.deletedAt && (!prev || !prev.deletedAt)) {
          getViewsById(bookKey.split('-')[0]!).forEach((v) => removeBookNoteOverlays(v, note));
        } else if (note.type === 'annotation' && !note.deletedAt && note.cfi && view) {
          try {
            view.addAnnotation(note);
          } catch {
            // The annotation may not belong to the current spine index.
          }
        }
      }
    }

    // The open book reads its view settings from the reader store, not from
    // the stored config: a pulled book CSS (#8245) and its Read Aloud characters
    // go there too, or the next settings change writes the old ones back. This
    // runs before setConfig: setViewSettings also writes the stored config,
    // and only `working` holds everything the pull merged (the page count too).
    const liveViewSettings = getViewSettings(bookKey);
    const stylesheets =
      liveViewSettings &&
      pickNewerUserStylesheets(liveViewSettings, working.viewSettings, liveViewSettings);
    const ttsRoles =
      liveViewSettings &&
      pickNewerTTSRoles(liveViewSettings.ttsRoles, working.viewSettings?.ttsRoles);
    if (liveViewSettings && (stylesheets || ttsRoles)) {
      setViewSettings(bookKey, {
        ...liveViewSettings,
        ...stylesheets,
        ...(ttsRoles && { ttsRoles }),
      });
    }
    if (working.location !== config.location) {
      notReadingUntilRef.current = Date.now() + REMOTE_MOVE_QUIET_MS;
    }
    setConfig(bookKey, working);
    if (conflict && held) {
      heldPositionRef.current = held;
      setSyncConflict(conflict);
    }
    // A position in a feed article that isn't here is kept for the other devices
    // (see setProgress), so the view can be elsewhere. It goes there once an
    // update brings the article; a book that loads again opens there.
    const { location } = working;
    const isPrimary = useReaderStore.getState().getViewState(bookKey)?.isPrimary;
    const shown = bookDoc && isPrimary && getBookProgress(bookKey)?.location;
    const isElsewhere = !!shown && shown !== config.location;
    if (
      bookDoc &&
      isMissing(location) &&
      awaitsFeedUpdate(bookKey, bookDoc) &&
      !(await showFeedUpdate(envConfig, bookKey))
    ) {
      return true;
    }
    const hasTurned = getConfig(bookKey)?.location !== location;
    // Parity with the native cloud sync (and KOSync): a merged remote position
    // has to move the LIVE view, not just the stored config. Writing the config
    // alone left the reader on the old page until the book was closed and
    // reopened, while the hint below already claimed the progress had been
    // applied (#5883). `working` is masked per backend, so this is skipped when
    // every pulling backend opted out of progress.
    if (remoteProgressApplied(config.location, location) || isElsewhere) {
      const view = getView(bookKey);
      // Don't yank the view while previewing a deep-link target — the user came
      // here to look at a specific annotation. The merged config is already
      // stored, so the next open resolves to the synced position normally.
      const previewing = useReaderStore.getState().getViewState(bookKey)?.previewMode;
      if (view && !previewing && !hasTurned && !isMissing(location)) {
        // `view.goTo` swallows its own resolution failures, so an unresolvable
        // remote CFI leaves the reader where it is instead of throwing here.
        notReadingUntilRef.current = Date.now() + REMOTE_MOVE_QUIET_MS;
        await view.goTo(location!);
        // Announce only once the position is actually on screen, so the hint
        // never lies about what the user is looking at.
        eventDispatcher.dispatch('hint', {
          bookKey,
          message: _('Reading Progress Synced'),
        });
      }
    }
    const latest = getConfig(bookKey);
    if (latest) await saveConfig(envConfig, bookKey, latest, settings);
    return true;
  }, [
    isReady,
    bookKey,
    engines,
    getConfig,
    getBookData,
    getView,
    getViewsById,
    getViewSettings,
    setViewSettings,
    setConfig,
    saveConfig,
    allowsPull,
    sliceFor,
    pairingFor,
    cfiFromXPointer,
    updateLastSyncedAt,
    envConfig,
    settings,
    handleSyncError,
    _,
  ]);

  /** Fork: the reader's answer to the sync-choice dialog. */
  const resolveSyncConflict = useCallback(
    async (choice: SyncChoice) => {
      const held = heldPositionRef.current;
      heldPositionRef.current = null;
      setSyncConflict(null);
      if (!held) return;
      if (choice === 'remote') {
        notReadingUntilRef.current = Date.now() + REMOTE_MOVE_QUIET_MS;
        setConfig(bookKey, {
          location: held.location,
          progress: held.progress,
          xpointer: held.xpointer,
          progressUpdatedAt: held.clock,
        });
        const view = getView(bookKey);
        if (view && held.location) {
          await view.goTo(held.location);
          eventDispatcher.dispatch('hint', { bookKey, message: _('Reading Progress Synced') });
        }
      } else {
        // Either way the reader answered for this remote position.
        setConfig(bookKey, { declinedRemoteClock: held.clock });
        if (choice === 'furthest') eventDispatcher.dispatch('go-to-furthest', { bookKey });
      }
      const latest = getConfig(bookKey);
      if (latest) await saveConfig(envConfig, bookKey, latest, settings);
    },
    [bookKey, getView, getConfig, setConfig, saveConfig, envConfig, settings, _],
  );

  // Stash the latest callbacks in a ref so the event-bridge effect doesn't
  // re-bind on every render (pattern from useKOSync).
  const syncRefs = useRef({ pushNow, pullNow, pushBookFileNow, pushBookCoverNow });
  useEffect(() => {
    syncRefs.current = { pushNow, pullNow, pushBookFileNow, pushBookCoverNow };
  }, [pushNow, pullNow, pushBookFileNow, pushBookCoverNow]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const debouncedPush = useCallback(
    debounce(() => {
      if (!dirtyRef.current) return;
      syncRefs.current.pushNow();
    }, PUSH_DEBOUNCE_MS),
    [],
  );

  const markDirtyAndSchedule = useCallback(() => {
    dirtyRef.current = true;
    debouncedPush();
  }, [debouncedPush]);

  // A first page waits for a pull that works (see pushNow). When no place came
  // with it, the page goes out now: nothing else would send it.
  const pullAgain = useCallback(async () => {
    await syncRefs.current.pullNow();
    if (dirtyRef.current && isFirstOpenPage(getConfig(bookKey))) await syncRefs.current.pushNow();
  }, [bookKey, getConfig]);

  // Pull once on book open (waiting for a known location), then push if the
  // remote was empty so the per-book directory is created on first use. The
  // book-file/cover uploads ride along on the same trigger.
  useEffect(() => {
    if (!isReady) return;
    if (!progress?.location) return;
    if (hasPulledOnce.current) return;
    hasPulledOnce.current = true;
    if (Date.now() - lastPulledAtRef.current < OPEN_PULL_SKIP_MS) return;
    (async () => {
      const merged = await syncRefs.current.pullNow();
      // Still the first page: no place came, and a push may have been held back.
      if (!merged || isFirstOpenPage(getConfig(bookKey))) {
        dirtyRef.current = true;
        await syncRefs.current.pushNow();
      }
      await Promise.all([syncRefs.current.pushBookCoverNow(), syncRefs.current.pushBookFileNow()]);
    })();
  }, [isReady, progress?.location]);

  // Fork: stamp the position clock on a real page turn only. The first location
  // after opening restores the saved place, the view then settles, and applying
  // a pulled position moves it again; none of those is reading. Stamping them
  // (through `updatedAt`) let a book opened but not read overwrite the position
  // another device had reached.
  useEffect(() => {
    const location = progress?.location;
    if (!location) return;
    const previous = previousLocationRef.current;
    previousLocationRef.current = location;
    if (previous === undefined) {
      notReadingUntilRef.current = Math.max(
        notReadingUntilRef.current,
        Date.now() + OPEN_SETTLE_MS,
      );
      return;
    }
    if (previous === location || Date.now() < notReadingUntilRef.current) return;
    setConfig(bookKey, { progressUpdatedAt: Date.now() });
  }, [progress?.location, bookKey, setConfig]);

  // Auto-push on progress changes (debounced; the dirty check short-circuits).
  useEffect(() => {
    if (!isReady) return;
    if (!progress?.location) return;
    markDirtyAndSchedule();
  }, [isReady, progress?.location, markDirtyAndSchedule]);

  /**
   * Fork: record `location` as the furthest place read. `epoch` is the current
   * one to extend the record, or a new one (the time) to reset it.
   */
  const writeFurthest = useCallback(
    async (location: string, fraction: number, epoch: number) => {
      const config = getConfig(bookKey);
      if (!config) return;
      const { xpointer } = await withCurrentXPointer({ ...config, location });
      setConfig(bookKey, {
        furthest: {
          epoch,
          fraction,
          progress: config.progress,
          location,
          ...(xpointer ? { xpointer } : {}),
          reachedAt: Date.now(),
        },
      });
      const latest = getConfig(bookKey);
      if (latest) await saveConfig(envConfig, bookKey, latest, settings);
      markDirtyAndSchedule();
    },
    [
      bookKey,
      getConfig,
      setConfig,
      saveConfig,
      envConfig,
      settings,
      withCurrentXPointer,
      markDirtyAndSchedule,
    ],
  );

  // Fork: a place counts as the furthest read only after the reader stays on it
  // for FURTHEST_DWELL_MS, and only when they turned pages to get there. A jump
  // from the table of contents, or a drag of the progress bar, starts nothing.
  // A book with no furthest yet takes the place it opens at once it is read.
  useEffect(() => {
    const location = progress?.location;
    const fraction = progress?.fraction;
    if (!location || typeof fraction !== 'number') return;
    const previous = previousFractionRef.current;
    previousFractionRef.current = fraction;
    clearTimeout(furthestTimerRef.current);
    const furthest = getConfig(bookKey)?.furthest;
    const reading =
      previous === undefined
        ? !furthest
        : Date.now() >= notReadingUntilRef.current && countsAsReading(previous, fraction);
    if (!reading || (furthest && fraction <= furthest.fraction)) return;
    furthestTimerRef.current = setTimeout(() => {
      const current = getConfig(bookKey)?.furthest;
      if (current && fraction <= current.fraction) return;
      void writeFurthest(location, fraction, current?.epoch ?? 0);
    }, FURTHEST_DWELL_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress?.location]);

  useEffect(() => () => clearTimeout(furthestTimerRef.current), []);

  // Fork: "Go to furthest page" and "Reset furthest page to here" in the view menu.
  useEffect(() => {
    const forThisBook = (event: CustomEvent) =>
      !event.detail?.bookKey || event.detail.bookKey === bookKey;
    const hint = (message: string) => eventDispatcher.dispatch('hint', { bookKey, message });
    const handleGoTo = async (event: CustomEvent) => {
      if (!forThisBook(event)) return;
      const furthest = getConfig(bookKey)?.furthest;
      if (!furthest) {
        hint(_('No furthest page recorded yet'));
        return;
      }
      const cfi =
        furthest.location || (furthest.xpointer ? await cfiFromXPointer(furthest.xpointer) : null);
      const view = getView(bookKey);
      if (!cfi || !view) {
        hint(_('Could not go to the furthest page'));
        return;
      }
      await view.goTo(cfi);
    };
    const handleReset = async (event: CustomEvent) => {
      if (!forThisBook(event)) return;
      const { location, fraction } = latestProgressRef.current ?? {};
      if (!location || typeof fraction !== 'number') return;
      await writeFurthest(location, fraction, Date.now());
      hint(_('Furthest page reset to here'));
    };
    eventDispatcher.on('go-to-furthest', handleGoTo);
    eventDispatcher.on('reset-furthest', handleReset);
    return () => {
      eventDispatcher.off('go-to-furthest', handleGoTo);
      eventDispatcher.off('reset-furthest', handleReset);
    };
  }, [bookKey, _, getConfig, getView, cfiFromXPointer, writeFurthest]);

  // Fork: the reader menu's Devices list. It reads every device's record from
  // each backend this device pulls from, and shows this device's own row from
  // the live position so it is never a push behind.
  useEffect(() => {
    const handleShow = async (event: CustomEvent) => {
      if (event.detail?.bookKey !== bookKey) return;
      const book = getBookData(bookKey)?.book;
      const first = engines[0]?.kind;
      const thisDeviceId = first ? deviceIdFor(first) : '';
      setDeviceList({ loading: true, devices: [], thisDeviceId });
      const found: DeviceRecord[] = [];
      let readAny = false;
      for (const { kind, engine } of engines) {
        if (!book || !allowsPull(kind)) continue;
        try {
          found.push(...(await engine.pullDeviceRecords(book, pairingFor(kind))));
          readAny = true;
        } catch (e) {
          console.warn('file sync device list failed', kind, e);
        }
      }
      const config = getConfig(bookKey);
      const own = config ? buildDeviceRecord(thisDeviceId, deviceName, config) : null;
      if (own) found.push(own);
      setDeviceList({
        loading: false,
        failed: !readAny,
        devices: mergeDeviceLists(found),
        thisDeviceId,
      });
    };
    eventDispatcher.on('show-sync-devices', handleShow);
    return () => eventDispatcher.off('show-sync-devices', handleShow);
  }, [bookKey, engines, getBookData, getConfig, allowsPull, pairingFor, deviceIdFor, deviceName]);

  const closeDeviceList = useCallback(() => setDeviceList(null), []);
  // Applying the book's own CSS (#8245) or changing its Read Aloud characters
  // turns no page, so it schedules its own push.
  useEffect(() => {
    if (!isReady || !(stylesheetsUpdatedAt || ttsRolesUpdatedAt)) return;
    markDirtyAndSchedule();
  }, [isReady, stylesheetsUpdatedAt, ttsRolesUpdatedAt, markDirtyAndSchedule]);

  // Booknote mutations: hash on length + max(updatedAt, deletedAt) so a pure
  // re-render with a fresh array reference doesn't fire a push.
  const config = getConfig(bookKey);
  const booknoteFingerprint = useMemo(() => {
    const notes = config?.booknotes ?? [];
    let max = 0;
    for (const n of notes) {
      const t = Math.max(n.updatedAt ?? 0, n.deletedAt ?? 0);
      if (t > max) max = t;
    }
    return `${notes.length}:${max}`;
  }, [config?.booknotes]);
  useEffect(() => {
    if (!isReady) return;
    // The first render after a pull populates booknotes; don't treat as an edit.
    if (Date.now() - lastPulledAtRef.current < 1_000) return;
    markDirtyAndSchedule();
  }, [isReady, booknoteFingerprint, markDirtyAndSchedule]);

  // Manual triggers: settings UI / reader-close can dispatch these.
  useEffect(() => {
    const handlePush = (event: CustomEvent) => {
      if (event.detail?.bookKey && event.detail.bookKey !== bookKey) return;
      dirtyRef.current = true;
      fileSyncedRef.current.clear();
      coverSyncedRef.current.clear();
      debouncedPush.flush();
      syncRefs.current.pushBookFileNow();
      syncRefs.current.pushBookCoverNow();
    };
    const handlePull = (event: CustomEvent) => {
      if (event.detail?.bookKey && event.detail.bookKey !== bookKey) return;
      lastPulledAtRef.current = 0;
      hasPulledOnce.current = false;
      void pullAgain();
    };
    eventDispatcher.on('push-file-sync', handlePush);
    eventDispatcher.on('pull-file-sync', handlePull);
    eventDispatcher.on('flush-file-sync', handlePush);
    return () => {
      eventDispatcher.off('push-file-sync', handlePush);
      eventDispatcher.off('pull-file-sync', handlePull);
      eventDispatcher.off('flush-file-sync', handlePush);
    };
  }, [bookKey, debouncedPush, pullAgain]);

  // Window blur ⇒ push pending changes. Window focus ⇒ pull (cooldown-gated).
  useWindowActiveChanged((isActive) => {
    if (!isReady) return;
    if (isActive) {
      if (Date.now() - lastPulledAtRef.current < PULL_COOLDOWN_MS) return;
      void pullAgain();
    } else if (dirtyRef.current) {
      debouncedPush.flush();
    }
  });

  // Flush any pending debounced push when the hook unmounts (book closed).
  useEffect(() => {
    return () => {
      debouncedPush.flush();
    };
  }, [debouncedPush]);

  return { pushNow, pullNow, syncConflict, resolveSyncConflict, deviceList, closeDeviceList };
};

export default useFileSync;
