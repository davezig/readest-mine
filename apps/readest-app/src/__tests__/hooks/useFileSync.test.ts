// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor as waitForWithOptions } from '@testing-library/react';
import type { Book, BookConfig, BookNote } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import type { FileSyncBackendKind } from '@/services/sync/file/providerRegistry';
import { FileSyncEngine } from '@/services/sync/file/engine';
import { FileSyncError } from '@/services/sync/file/provider';
import { buildRemotePayload, type RemoteBookConfig } from '@/services/sync/file/wire';
import { eventDispatcher } from '@/utils/event';
import { FURTHEST_DWELL_MS } from '@/services/sync/file/furthest';

const waitFor = <T>(callback: () => T | Promise<T>) =>
  waitForWithOptions(callback, { interval: 1 });

/**
 * Issue #5062 — cloud sync providers are independently selectable, so a book
 * being read can mirror to several file-sync backends (WebDAV, Google Drive,
 * S3, OneDrive) at once. `useFileSync` used to be built around exactly one
 * active backend; these tests cover the multi-backend loop, in particular the
 * pull merge CHAIN — backend 2 must merge on top of what backend 1 already
 * merged, not the original local config, or backend 1's contribution is
 * silently dropped.
 */

const pushBookConfig = vi.fn(
  async (_book: Book, _config: BookConfig, _deviceId: string) => undefined,
);
const pushDeviceRecord = vi.fn(async (_book: Book, _record: unknown) => undefined);
const pullDeviceRecords = vi.fn(async (_book: Book, _pairing?: unknown) => [] as unknown[]);
const readBookConfig = vi.fn(async (_book: Book): Promise<RemoteBookConfig | null> => null);
const pullPairedConfigs = vi.fn(async (): Promise<RemoteBookConfig[]> => []);
const pushPairEntry = vi.fn(async () => undefined);
const computeContentFingerprint = vi.fn((): string | null => null);
const pushBookFile = vi.fn(async (_book: Book) => ({ uploaded: true }));
const pushBookCover = vi.fn(async (_book: Book) => ({ uploaded: true }));

vi.mock('@/services/sync/file/engine', () => ({
  FileSyncEngine: vi.fn(function (this: Record<string, unknown>) {
    this['pushBookConfig'] = pushBookConfig;
    this['pushDeviceRecord'] = pushDeviceRecord;
    this['pullDeviceRecords'] = pullDeviceRecords;
    this['readBookConfig'] = readBookConfig;
    this['pullPairedConfigs'] = pullPairedConfigs;
    this['pushPairEntry'] = pushPairEntry;
    this['pushBookFile'] = pushBookFile;
    this['pushBookCover'] = pushBookCover;
  }),
}));

vi.mock('@/services/sync/file/pairing', () => ({
  computeContentFingerprint: () => computeContentFingerprint(),
}));

vi.mock('@/services/sync/file/providerRegistry', () => ({
  createFileSyncProvider: vi.fn(async () => ({}) as never),
}));

vi.mock('@/services/sync/file/appLocalStore', () => ({
  createAppLocalStore: vi.fn(() => ({}) as never),
}));

vi.mock('@/services/sync/file/runLibrarySync', () => ({
  canBackendRun: vi.fn(() => true),
}));

// Per-test-settable routing input: which backends are enabled right now.
const routing = vi.hoisted(() => ({
  backends: [] as FileSyncBackendKind[],
}));

vi.mock('@/services/sync/cloudSyncProvider', () => ({
  getActiveFileSyncBackends: () => routing.backends,
  settingsKeyForBackend: (kind: FileSyncBackendKind) => (kind === 'gdrive' ? 'googleDrive' : kind),
}));

vi.mock('@/hooks/useQuotaStats', () => ({
  useQuotaStats: () => ({ userProfilePlan: 'pro' }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

// Stable references across renders: a fresh object per call would make the
// engine-building effect (keyed in part on `appService`/`envConfig`) refire
// every render and loop forever.
const envMocks = vi.hoisted(() => ({ envConfig: {}, appService: {} }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => envMocks,
}));

vi.mock('@/app/reader/hooks/useWindowActiveChanged', () => ({
  useWindowActiveChanged: () => {},
}));

const settingsState = vi.hoisted(() => ({
  settings: {
    webdav: { enabled: true, serverUrl: 'https://dav.example', username: 'u', password: 'p' },
    googleDrive: { enabled: true },
  } as unknown as SystemSettings,
}));
const setSettingsMock = vi.fn((next: SystemSettings) => {
  settingsState.settings = next;
});
const saveSettingsMock = vi.fn(async () => {});

vi.mock('@/store/settingsStore', () => {
  const useSettingsStore = () => ({
    settings: settingsState.settings,
    setSettings: setSettingsMock,
    saveSettings: saveSettingsMock,
  });
  useSettingsStore.getState = () => ({
    settings: settingsState.settings,
    setSettings: setSettingsMock,
    saveSettings: saveSettingsMock,
  });
  return { useSettingsStore };
});

const makeBook = (): Book => ({
  hash: 'h1',
  format: 'EPUB',
  title: 'Book 1',
  sourceTitle: 'Book 1',
  author: 'A',
  createdAt: 1,
  updatedAt: 1,
});

// The wire carries the position clock; a test that sets only `updatedAt` means that one.
const remoteConfig = (config: BookConfig, deviceName?: string) =>
  buildRemotePayload(
    makeBook(),
    { progressUpdatedAt: config.updatedAt, ...config },
    'remote',
    deviceName,
  );

const bookDataState = vi.hoisted(() => ({
  config: { updatedAt: 1, location: 'local-loc', booknotes: [] } as BookConfig,
}));
const getConfigMock = vi.fn((_key: string) => bookDataState.config);
const setConfigMock = vi.fn((_key: string, partial: Partial<BookConfig>) => {
  bookDataState.config = { ...bookDataState.config, ...partial };
});
const saveConfigMock = vi.fn(async () => {});
const getBookDataMock = vi.fn(() => ({ book: makeBook() }));

vi.mock('@/store/bookDataStore', () => {
  const state = {
    getConfig: getConfigMock,
    setConfig: setConfigMock,
    saveConfig: saveConfigMock,
    getBookData: getBookDataMock,
  };
  const useBookDataStore = <R>(selector?: (s: typeof state) => R) =>
    selector ? selector(state) : (state as unknown as R);
  useBookDataStore.getState = () => state;
  return { useBookDataStore };
});

const viewState = vi.hoisted(() => ({
  view: null as null | { goTo: (cfi: string) => Promise<void> },
}));
const readerState = vi.hoisted(() => ({
  viewSettings: null as Record<string, unknown> | null,
}));
const setViewSettingsMock = vi.fn();
vi.mock('@/store/readerStore', () => {
  const state = {
    getView: () => viewState.view,
    getViewsById: () => [],
    getViewState: () => ({ previewMode: false }),
    getViewSettings: () => readerState.viewSettings,
    setViewSettings: setViewSettingsMock,
  };
  const useReaderStore = <R>(selector?: (s: typeof state) => R) =>
    selector ? selector(state) : (state as unknown as R);
  useReaderStore.getState = () => state;
  return { useReaderStore };
});

// Mutable so lock tests can drive the real user path: dispatch the manual
// pull event, then change the location (a page turn) to make the open-book
// effect re-fire, instead of calling the uploaders directly.
const progressState = vi.hoisted(() => ({
  location: 'local-loc',
  fraction: undefined as number | undefined,
}));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ location: progressState.location, fraction: progressState.fraction }),
}));

const { useFileSync } = await import('@/app/reader/hooks/useFileSync');

const noteA: BookNote = {
  id: 'a',
  type: 'annotation',
  cfi: 'epubcfi(/6/4!/4/2/2:0)',
  note: '',
  createdAt: 1,
  updatedAt: 1,
};
const noteB: BookNote = {
  id: 'b',
  type: 'annotation',
  cfi: 'epubcfi(/6/8!/4/2/2:0)',
  note: '',
  createdAt: 2,
  updatedAt: 2,
};

beforeEach(() => {
  vi.clearAllMocks();
  routing.backends = ['webdav', 'gdrive'];
  settingsState.settings = {
    webdav: { enabled: true, serverUrl: 'https://dav.example', username: 'u', password: 'p' },
    googleDrive: { enabled: true },
  } as unknown as SystemSettings;
  bookDataState.config = { updatedAt: 1, location: 'local-loc', booknotes: [] };
  progressState.location = 'local-loc';
  progressState.fraction = undefined;
  viewState.view = null;
  readerState.viewSettings = null;
  pushBookConfig.mockResolvedValue(undefined);
  readBookConfig.mockResolvedValue(null);
  pushBookFile.mockResolvedValue({ uploaded: true });
  pushBookCover.mockResolvedValue({ uploaded: true });
});

afterEach(() => {
  cleanup();
});

describe('useFileSync across multiple backends (#5062)', () => {
  test('pulling from two backends chains the merges', async () => {
    // Only WebDAV sends a location. Google Drive contributes its own newer
    // note but must not reset the working location to the local one.
    readBookConfig
      .mockResolvedValueOnce(
        remoteConfig({ updatedAt: 2, location: 'from-webdav', booknotes: [noteA] }),
      )
      .mockResolvedValueOnce(remoteConfig({ updatedAt: 3, booknotes: [noteB] }));

    renderHook(() => useFileSync('h1-view1'));

    await waitFor(() =>
      expect(setConfigMock).toHaveBeenCalledWith(
        'h1-view1',
        expect.objectContaining({ location: 'from-webdav', booknotes: [noteA, noteB] }),
      ),
    );
    expect(readBookConfig).toHaveBeenCalledTimes(2);
  });

  test('preserves a font change and new highlight saved while a pull is in flight', async () => {
    routing.backends = ['webdav'];
    bookDataState.config = {
      ...bookDataState.config,
      viewSettings: { defaultFontSize: 14 },
    };
    const request = Promise.withResolvers<RemoteBookConfig>();
    readBookConfig.mockReturnValueOnce(request.promise);
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(readBookConfig).toHaveBeenCalledTimes(1));

    setConfigMock('h1-view1', {
      updatedAt: 3,
      progressUpdatedAt: 3,
      location: 'turned-page',
      viewSettings: { defaultFontSize: 20 },
      booknotes: [noteA],
    });
    request.resolve(
      remoteConfig({ updatedAt: 2, location: 'older-remote-location', booknotes: [noteB] }),
    );

    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(1));
    const expected = {
      location: 'turned-page',
      viewSettings: { defaultFontSize: 20 },
      booknotes: [noteA, noteB],
    };
    expect(bookDataState.config).toMatchObject(expected);
    expect(saveConfigMock).toHaveBeenCalledWith(
      expect.anything(),
      'h1-view1',
      expect.objectContaining(expected),
      expect.anything(),
    );
    await act(async () => result.current.pushNow());
    expect(pushBookConfig).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining(expected),
      expect.anything(),
      expect.anything(),
    );
  });

  test('preserves a deleted highlight while the sync timestamp is being saved', async () => {
    routing.backends = ['webdav'];
    bookDataState.config = { ...bookDataState.config, booknotes: [noteA] };
    const saveTimestamp = Promise.withResolvers<void>();
    saveSettingsMock.mockReturnValueOnce(saveTimestamp.promise);
    readBookConfig.mockResolvedValueOnce(remoteConfig({ updatedAt: 2, booknotes: [noteA, noteB] }));
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(saveSettingsMock).toHaveBeenCalledTimes(1));

    const deleted = { ...noteA, updatedAt: 3, deletedAt: 3 };
    setConfigMock('h1-view1', { updatedAt: 3, booknotes: [deleted] });
    saveTimestamp.resolve();

    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(1));
    expect(bookDataState.config.booknotes).toEqual([deleted, noteB]);
  });

  test('pushes the config to every enabled backend', async () => {
    // The default pull resolves `applied: false` (empty remote), which makes
    // the open-pull effect fall through to an immediate push.
    renderHook(() => useFileSync('h1-view1'));

    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(2));
  });

  test('one backend failing does not stop the other', async () => {
    pushBookConfig.mockRejectedValueOnce(new Error('drive down')).mockResolvedValueOnce(undefined);

    renderHook(() => useFileSync('h1-view1'));

    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(2));
  });
});

/**
 * Review fixes on top of the initial multi-backend conversion: a single
 * boolean auth-notified guard re-firing forever, a cross-backend sub-toggle
 * leak in the pull chain, and three failure-isolation / lock-release paths
 * that were never pinned by a test.
 */
describe('useFileSync review fixes', () => {
  test('one backend pull failing does not stop the other from applying (no break in the catch)', async () => {
    // webdav's pull throws; gdrive's must still run and its merge must still
    // land in the applied config — a `break` in the catch would abort the
    // loop after webdav and gdrive would never be called.
    readBookConfig
      .mockRejectedValueOnce(new Error('webdav down'))
      .mockResolvedValueOnce(remoteConfig({ updatedAt: 2, location: 'from-gdrive' }));

    renderHook(() => useFileSync('h1-view1'));

    await waitFor(() =>
      expect(setConfigMock).toHaveBeenCalledWith(
        'h1-view1',
        expect.objectContaining({ location: 'from-gdrive' }),
      ),
    );
    expect(readBookConfig).toHaveBeenCalledTimes(2);
  });

  test('a malformed config does not stop a sibling backend from applying', async () => {
    readBookConfig
      .mockResolvedValueOnce({ schemaVersion: 1 } as RemoteBookConfig)
      .mockResolvedValueOnce(remoteConfig({ updatedAt: 2, booknotes: [noteB] }));

    renderHook(() => useFileSync('h1-view1'));

    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(1));
    expect(bookDataState.config.booknotes).toEqual([noteB]);
  });

  // These four tests drive the real user path instead of calling the
  // uploaders directly: `handlePull` (the manual "Sync now" pull bridge)
  // resets `lastPulledAtRef` / `hasPulledOnce` but does NOT touch the upload
  // locks, so the open-book effect re-firing on the next `progress.location`
  // change (a page turn) re-runs `pushBookFileNow` / `pushBookCoverNow` with
  // the locks intact — a genuine "tap Sync now, then turn a page" flow.
  // Every `readBookConfig` call is made to reject so `lastPulledAtRef` stays
  // 0 and the `OPEN_PULL_SKIP_MS` gate never blocks the re-run; no fake
  // timers needed.

  test('a failed book-file upload releases the backend lock so a later attempt retries', async () => {
    routing.backends = ['webdav'];
    settingsState.settings = {
      webdav: {
        enabled: true,
        serverUrl: 'https://dav.example',
        username: 'u',
        password: 'p',
        syncBooks: true,
      },
    } as unknown as SystemSettings;
    readBookConfig.mockRejectedValue(new Error('remote unreachable'));
    pushBookFile.mockRejectedValueOnce(new Error('network blip'));

    const { rerender } = renderHook(() => useFileSync('h1-view1'));

    // The natural book-open flow drives the first (failing) attempt.
    await waitFor(() => expect(pushBookFile).toHaveBeenCalledTimes(1));

    // Tap "Sync now", then turn a page.
    await eventDispatcher.dispatch('pull-file-sync', { bookKey: 'h1-view1' });
    progressState.location = 'local-loc-2';
    rerender();

    // Must retry because the failed attempt released its own lock.
    await waitFor(() => expect(pushBookFile).toHaveBeenCalledTimes(2));
  });

  test('a backend that uploaded its book file successfully is not re-uploaded on a later attempt', async () => {
    routing.backends = ['webdav'];
    settingsState.settings = {
      webdav: {
        enabled: true,
        serverUrl: 'https://dav.example',
        username: 'u',
        password: 'p',
        syncBooks: true,
      },
    } as unknown as SystemSettings;
    readBookConfig.mockRejectedValue(new Error('remote unreachable'));
    // Default mock resolves { uploaded: true } — the natural attempt succeeds.

    const { rerender } = renderHook(() => useFileSync('h1-view1'));

    await waitFor(() => expect(pushBookFile).toHaveBeenCalledTimes(1));

    // Tap "Sync now", then turn a page.
    await eventDispatcher.dispatch('pull-file-sync', { bookKey: 'h1-view1' });
    progressState.location = 'local-loc-2';
    rerender();

    // The second push cycle has been entered (proxy signal for the re-fired
    // effect having run), then flush any remaining microtasks.
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // Still 1 — the lock from the successful attempt stays set.
    expect(pushBookFile).toHaveBeenCalledTimes(1);
  });

  test('a failed cover upload releases the backend lock so a later attempt retries', async () => {
    routing.backends = ['webdav'];
    readBookConfig.mockRejectedValue(new Error('remote unreachable'));
    pushBookCover.mockRejectedValueOnce(new Error('network blip'));

    const { rerender } = renderHook(() => useFileSync('h1-view1'));

    await waitFor(() => expect(pushBookCover).toHaveBeenCalledTimes(1));

    // Tap "Sync now", then turn a page.
    await eventDispatcher.dispatch('pull-file-sync', { bookKey: 'h1-view1' });
    progressState.location = 'local-loc-2';
    rerender();

    await waitFor(() => expect(pushBookCover).toHaveBeenCalledTimes(2));
  });

  test('a backend that uploaded its cover successfully is not re-uploaded on a later attempt', async () => {
    routing.backends = ['webdav'];
    readBookConfig.mockRejectedValue(new Error('remote unreachable'));
    // Default mock resolves { uploaded: true } — the natural attempt succeeds.

    const { rerender } = renderHook(() => useFileSync('h1-view1'));

    await waitFor(() => expect(pushBookCover).toHaveBeenCalledTimes(1));

    // Tap "Sync now", then turn a page.
    await eventDispatcher.dispatch('pull-file-sync', { bookKey: 'h1-view1' });
    progressState.location = 'local-loc-2';
    rerender();

    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // Still 1 — the lock from the successful attempt stays set.
    expect(pushBookCover).toHaveBeenCalledTimes(1);
  });

  test('the expired-session hint fires once per backend across many push cycles while a sibling keeps succeeding', async () => {
    routing.backends = ['webdav', 'gdrive'];
    // Engines are built in `activeKinds` order (webdav, then gdrive), and
    // every push cycle calls pushBookConfig once per engine in that fixed
    // order — so odd calls are webdav (kept healthy) and even calls are
    // gdrive (kept expired).
    let callIndex = 0;
    pushBookConfig.mockImplementation(async () => {
      callIndex += 1;
      if (callIndex % 2 === 0) {
        throw new FileSyncError('Drive session expired', 'AUTH_FAILED');
      }
      return undefined;
    });

    const hints: string[] = [];
    const onHint = (e: CustomEvent) => {
      const detail = e.detail as { message?: string } | undefined;
      if (detail?.message) hints.push(detail.message);
    };
    eventDispatcher.on('hint', onHint);

    const { result } = renderHook(() => useFileSync('h1-view1'));

    // Cycle 1: the natural book-open flow (default pull resolves
    // `applied: false`, which falls through to an immediate push).
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(2));

    // Cycles 2 and 3, driven directly instead of waiting on the 15s debounce.
    await act(async () => {
      await result.current.pushNow();
    });
    await act(async () => {
      await result.current.pushNow();
    });

    eventDispatcher.off('hint', onHint);

    expect(pushBookConfig).toHaveBeenCalledTimes(6);
    const expiredHints = hints.filter((m) => m === 'Google Drive session expired');
    expect(expiredHints).toHaveLength(1);
  });

  test('a backend with syncNotes false does not contribute its remote notes even when a sibling wants notes', async () => {
    routing.backends = ['webdav', 'gdrive'];
    settingsState.settings = {
      webdav: {
        enabled: true,
        serverUrl: 'https://dav.example',
        username: 'u',
        password: 'p',
        syncNotes: false,
      },
      googleDrive: { enabled: true, syncNotes: true },
    } as unknown as SystemSettings;

    readBookConfig
      .mockResolvedValueOnce(remoteConfig({ updatedAt: 2, booknotes: [noteA] }))
      .mockResolvedValueOnce(remoteConfig({ updatedAt: 3, booknotes: [noteB] }));

    renderHook(() => useFileSync('h1-view1'));

    await waitFor(() =>
      expect(setConfigMock).toHaveBeenCalledWith(
        'h1-view1',
        expect.objectContaining({ booknotes: [noteB] }),
      ),
    );
    expect(readBookConfig).toHaveBeenCalledTimes(2);
  });

  test('a push cycle across two backends stamps lastSyncedAt in a single settings save, not one per backend', async () => {
    // Default routing (`beforeEach`) already enables two backends (webdav, gdrive).
    const { result } = renderHook(() => useFileSync('h1-view1'));

    // Let the natural book-open flow settle before isolating a single cycle.
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(2));
    saveSettingsMock.mockClear();

    await act(async () => {
      await result.current.pushNow();
    });

    expect(pushBookConfig).toHaveBeenCalledTimes(4);
    expect(saveSettingsMock).toHaveBeenCalledTimes(1);
  });
});

/**
 * Fork: the position clock (`progressUpdatedAt`) moves only on a real page turn.
 * Opening a book restores a location, and applying a pulled position moves the
 * view; neither is reading, and stamping them let a book opened but not read
 * overwrite the position another device had reached.
 */
describe('useFileSync position clock', () => {
  // A page turn writes the clock alone; a merged pull writes the whole config.
  const stampCalls = () =>
    setConfigMock.mock.calls.filter(
      ([, partial]) => Object.keys(partial).join() === 'progressUpdatedAt',
    );
  const flush = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  test('the location restored on open is not a page turn', async () => {
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalled());
    await flush();
    expect(stampCalls()).toHaveLength(0);
  });

  test('a location change after the view settled stamps the position clock', async () => {
    let clock = 1_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const { rerender } = renderHook(() => useFileSync('h1-view1'));
      await waitFor(() => expect(pushBookConfig).toHaveBeenCalled());

      clock += 10_000;
      progressState.location = 'local-loc-2';
      rerender();

      await waitFor(() => expect(stampCalls()).toHaveLength(1));
      expect(stampCalls()[0]?.[1]).toEqual({ progressUpdatedAt: clock });
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('the view settling right after open is not a page turn', async () => {
    const { rerender } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalled());

    // Layout finishes and the first relocate reports a slightly different CFI.
    progressState.location = 'local-loc-settled';
    rerender();
    await flush();

    expect(stampCalls()).toHaveLength(0);
  });

  test('a location change caused by applying a pulled position is not a page turn', async () => {
    routing.backends = ['webdav'];
    readBookConfig.mockResolvedValueOnce(
      remoteConfig({ updatedAt: 2, location: 'from-webdav', booknotes: [] }),
    );
    const { rerender } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() =>
      expect(setConfigMock).toHaveBeenCalledWith(
        'h1-view1',
        expect.objectContaining({ location: 'from-webdav' }),
      ),
    );

    // The view lands on the start of the synced page.
    progressState.location = 'from-webdav-page-start';
    rerender();
    await flush();

    expect(stampCalls()).toHaveLength(0);
  });
});

/**
 * Fork: the furthest place read. A position only counts after the reader stays
 * on it for the dwell time, and only when they got there by turning pages, so
 * jumping to the end from the table of contents can't set it.
 */
describe('useFileSync furthest position', () => {
  const startFurthest = { epoch: 0, fraction: 0.4, reachedAt: 1, location: 'loc-0.4' };
  const furthestWrites = () =>
    setConfigMock.mock.calls.filter(
      ([, partial]) => !!(partial as Partial<BookConfig>).furthest,
    ) as Array<[string, { furthest: NonNullable<BookConfig['furthest']> }]>;

  // Fake only time itself: the hook's async setup runs on microtasks.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  const open = async (furthest?: BookConfig['furthest']) => {
    bookDataState.config = { updatedAt: 1, location: 'local-loc', booknotes: [], furthest };
    progressState.location = 'loc-0.4';
    progressState.fraction = 0.4;
    const hook = renderHook(() => useFileSync('h1-view1'));
    await advance(3_000); // the book settles after opening
    return hook;
  };

  const turnTo = (hook: { rerender: () => void }, location: string, fraction: number) => {
    progressState.location = location;
    progressState.fraction = fraction;
    return act(async () => hook.rerender());
  };

  test('a page turned forward and read for the dwell time becomes the furthest', async () => {
    const hook = await open(startFurthest);
    await turnTo(hook, 'loc-next', 0.41);
    await advance(FURTHEST_DWELL_MS + 100);

    expect(furthestWrites()).toHaveLength(1);
    expect(furthestWrites()[0]![1].furthest).toMatchObject({
      fraction: 0.41,
      location: 'loc-next',
      epoch: 0,
    });
  });

  test('leaving a page before the dwell time does not count', async () => {
    const hook = await open(startFurthest);
    await turnTo(hook, 'loc-next', 0.41);
    await advance(FURTHEST_DWELL_MS - 1_000);
    await turnTo(hook, 'loc-next-2', 0.42);
    await advance(FURTHEST_DWELL_MS - 1_000);

    expect(furthestWrites()).toHaveLength(0);
  });

  test('a jump forward, as from the table of contents, does not count even when read', async () => {
    const hook = await open(startFurthest);
    await turnTo(hook, 'loc-end', 0.95);
    await advance(FURTHEST_DWELL_MS * 3);

    expect(furthestWrites()).toHaveLength(0);
  });

  test('reading earlier pages again never lowers the furthest', async () => {
    const hook = await open(startFurthest);
    await turnTo(hook, 'loc-earlier', 0.39);
    await advance(FURTHEST_DWELL_MS * 3);

    expect(furthestWrites()).toHaveLength(0);
  });

  test('a book with no furthest yet takes the place it opens at, once it is read', async () => {
    await open(undefined);
    await advance(FURTHEST_DWELL_MS + 100);

    expect(furthestWrites()).toHaveLength(1);
    expect(furthestWrites()[0]![1].furthest).toMatchObject({ fraction: 0.4, location: 'loc-0.4' });
  });

  test('"go to furthest" takes the reader to it', async () => {
    const goTo = vi.fn(async () => {});
    viewState.view = { goTo };
    await open(startFurthest);

    await act(async () => {
      await eventDispatcher.dispatch('go-to-furthest', { bookKey: 'h1-view1' });
    });

    expect(goTo).toHaveBeenCalledWith('loc-0.4');
  });

  test('"reset furthest" makes the current place the furthest, beating any earlier one', async () => {
    await open({ ...startFurthest, fraction: 0.9, location: 'loc-0.9' });
    progressState.fraction = 0.4;

    await act(async () => {
      await eventDispatcher.dispatch('reset-furthest', { bookKey: 'h1-view1' });
    });

    expect(furthestWrites()).toHaveLength(1);
    const reset = furthestWrites()[0]![1].furthest;
    expect(reset).toMatchObject({ fraction: 0.4, location: 'loc-0.4' });
    expect(reset.epoch).toBeGreaterThan(0);
  });
});

/**
 * Fork: a pulled position that would surprise the reader (a move backward, a
 * long jump, a book still at its start while another device is far ahead) is
 * held and offered as a choice, instead of silently moving them.
 */
describe('useFileSync sync conflict', () => {
  const goTo = vi.fn(async (_cfi: string) => undefined);
  const near: BookConfig = {
    updatedAt: 1,
    location: 'near',
    progress: [10, 100],
    progressUpdatedAt: 100,
    booknotes: [],
  };
  const pulled = (over: Partial<BookConfig> = {}) =>
    remoteConfig(
      {
        ...near,
        updatedAt: 2,
        location: 'far',
        progress: [80, 100],
        progressUpdatedAt: 700,
        ...over,
      },
      'Kindle',
    );
  const flush = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  beforeEach(() => {
    goTo.mockClear();
    routing.backends = ['webdav'];
    bookDataState.config = { ...near };
    viewState.view = { goTo };
  });

  test('a long jump is held and offered with the other device name', async () => {
    readBookConfig.mockResolvedValueOnce(pulled());
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(result.current.syncConflict).not.toBeNull());
    expect(result.current.syncConflict).toMatchObject({
      deviceName: 'Kindle',
      localFraction: 0.1,
      remoteFraction: 0.8,
    });
    expect(bookDataState.config.location).toBe('near');
    expect(goTo).not.toHaveBeenCalled();
  });

  test('a small step forward is applied without asking', async () => {
    readBookConfig.mockResolvedValueOnce(pulled({ progress: [12, 100] }));
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('far'));
    expect(result.current.syncConflict).toBeNull();
  });

  test('a move backward is held', async () => {
    bookDataState.config = { ...near, progress: [60, 100] };
    readBookConfig.mockResolvedValueOnce(pulled({ progress: [20, 100] }));
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(result.current.syncConflict).not.toBeNull());
    expect(goTo).not.toHaveBeenCalled();
  });

  test('a remote that sent no fraction is applied as before', async () => {
    readBookConfig.mockResolvedValueOnce(pulled({ progress: undefined }));
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('far'));
    expect(result.current.syncConflict).toBeNull();
  });

  test('choosing the other device moves the reader there', async () => {
    readBookConfig.mockResolvedValueOnce(pulled());
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(result.current.syncConflict).not.toBeNull());
    await act(async () => {
      await result.current.resolveSyncConflict('remote');
    });
    expect(goTo).toHaveBeenCalledWith('far');
    expect(bookDataState.config).toMatchObject({ location: 'far', progressUpdatedAt: 700 });
    expect(result.current.syncConflict).toBeNull();
  });

  test('staying put is remembered for that remote position only', async () => {
    readBookConfig.mockResolvedValue(pulled());
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(result.current.syncConflict).not.toBeNull());
    await act(async () => {
      await result.current.resolveSyncConflict('stay');
    });
    expect(result.current.syncConflict).toBeNull();
    expect(bookDataState.config.declinedRemoteClock).toBe(700);

    // The same remote position comes round again: no dialog, no move.
    await act(async () => {
      await result.current.pullNow();
    });
    await flush();
    expect(result.current.syncConflict).toBeNull();
    expect(goTo).not.toHaveBeenCalled();
    expect(bookDataState.config.location).toBe('near');

    // A newer position from the other device asks again.
    readBookConfig.mockResolvedValue(pulled({ progressUpdatedAt: 900 }));
    await act(async () => {
      await result.current.pullNow();
    });
    expect(result.current.syncConflict).not.toBeNull();
  });

  test('choosing the furthest page read goes there and counts as an answer', async () => {
    const furthest = { epoch: 0, fraction: 0.95, reachedAt: 5, location: 'furthest-loc' };
    readBookConfig.mockResolvedValueOnce(pulled({ furthest }));
    const received: unknown[] = [];
    const listener = (e: CustomEvent) => {
      received.push(e.detail);
    };
    eventDispatcher.on('go-to-furthest', listener);
    try {
      const { result } = renderHook(() => useFileSync('h1-view1'));
      await waitFor(() => expect(result.current.syncConflict).not.toBeNull());
      expect(result.current.syncConflict?.furthestFraction).toBe(0.95);
      await act(async () => {
        await result.current.resolveSyncConflict('furthest');
      });
      expect(received).toEqual([{ bookKey: 'h1-view1' }]);
      expect(bookDataState.config.declinedRemoteClock).toBe(700);
      expect(result.current.syncConflict).toBeNull();
    } finally {
      eventDispatcher.off('go-to-furthest', listener);
    }
  });
});

// Issue #8245: a book's own custom CSS syncs on its own clock. The open book
// reads its view settings from the reader store, not from the stored config,
// so a pull that only rewrote the config left the old CSS on screen and let the
// next settings change write it back.
describe('useFileSync book stylesheets (#8245)', () => {
  test('a pulled book CSS reaches the open book', async () => {
    routing.backends = ['webdav'];
    readerState.viewSettings = { defaultFontSize: 14, userStylesheet: '', userUIStylesheet: '' };
    readBookConfig.mockResolvedValueOnce(
      remoteConfig({
        updatedAt: 2,
        viewSettings: {
          userStylesheet: 'img { display: none; }',
          userUIStylesheet: '',
          userStylesheetsUpdatedAt: 200,
        },
      } as BookConfig),
    );

    renderHook(() => useFileSync('h1-view1'));

    await waitFor(() => expect(setViewSettingsMock).toHaveBeenCalledTimes(1));
    expect(setViewSettingsMock.mock.calls[0]![1]).toMatchObject({
      defaultFontSize: 14,
      userStylesheet: 'img { display: none; }',
      userStylesheetsUpdatedAt: 200,
    });
  });

  test('a pull that brings a page count with the CSS keeps both in the stored config', async () => {
    routing.backends = ['webdav'];
    readerState.viewSettings = { userStylesheet: '', userUIStylesheet: '' };
    bookDataState.config = {
      ...bookDataState.config,
      viewSettings: { userStylesheet: '', userUIStylesheet: '' },
    } as BookConfig;
    // Like the reader store, setViewSettings also writes the book's config.
    setViewSettingsMock.mockImplementationOnce((_key: string, viewSettings: unknown) => {
      bookDataState.config = { ...bookDataState.config, viewSettings } as BookConfig;
    });
    readBookConfig.mockResolvedValueOnce(
      remoteConfig({
        updatedAt: 2,
        viewSettings: {
          referencePageCount: 300,
          userStylesheet: 'img { display: none; }',
          userUIStylesheet: '',
          userStylesheetsUpdatedAt: 200,
        },
      } as BookConfig),
    );

    renderHook(() => useFileSync('h1-view1'));

    await waitFor(() => expect(saveConfigMock).toHaveBeenCalled());
    expect(bookDataState.config.viewSettings).toMatchObject({
      referencePageCount: 300,
      userStylesheet: 'img { display: none; }',
      userStylesheetsUpdatedAt: 200,
    });
  });

  test('applying a book’s CSS pushes it without a page turn', async () => {
    vi.useFakeTimers();
    try {
      routing.backends = ['webdav'];
      readerState.viewSettings = { userStylesheet: '', userUIStylesheet: '' };
      const { rerender } = renderHook(() => useFileSync('h1-view1'));
      // Let the open pull, its push and the progress push run out.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      const pushes = pushBookConfig.mock.calls.length;
      expect(pushes).toBeGreaterThan(0);

      readerState.viewSettings = {
        userStylesheet: 'img { display: none; }',
        userUIStylesheet: '',
        userStylesheetsUpdatedAt: 200,
      };
      rerender();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });

      expect(pushBookConfig).toHaveBeenCalledTimes(pushes + 1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('useFileSync paired copies', () => {
  test("a paired copy's newer position reaches this book, merged after its own config", async () => {
    routing.backends = ['webdav'];
    pullPairedConfigs.mockResolvedValue([
      remoteConfig({ updatedAt: 5, location: 'paired-loc', booknotes: [noteB] }),
    ]);
    computeContentFingerprint.mockReturnValue('same-text');
    getBookDataMock.mockReturnValue({ book: { ...makeBook(), metaHash: 'm1' } });
    readBookConfig.mockResolvedValueOnce(
      remoteConfig({ updatedAt: 2, location: 'own-loc', booknotes: [noteA] }),
    );
    try {
      renderHook(() => useFileSync('h1-view1'));
      await waitFor(() => expect(bookDataState.config.location).toBe('paired-loc'));
      expect(bookDataState.config.booknotes).toEqual([noteA, noteB]);
    } finally {
      computeContentFingerprint.mockReturnValue(null);
      getBookDataMock.mockReturnValue({ book: makeBook() });
    }
  });
});

/**
 * Fork: each device publishes where it is in the book, and the reader menu can
 * list every device that reads it.
 */
describe('useFileSync devices', () => {
  const read: BookConfig = {
    updatedAt: 9,
    location: 'loc',
    progress: [30, 100],
    progressUpdatedAt: 5000,
    booknotes: [],
  };

  beforeEach(() => {
    routing.backends = ['webdav'];
    pushDeviceRecord.mockClear();
    pullDeviceRecords.mockReset();
    pullDeviceRecords.mockResolvedValue([]);
    bookDataState.config = { ...read };
  });

  test('a push publishes this device with its name, position and last page turn', async () => {
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushDeviceRecord).toHaveBeenCalled());
    const record = pushDeviceRecord.mock.calls[0]?.[1];
    expect(record).toMatchObject({
      schemaVersion: 1,
      fraction: 0.3,
      progress: [30, 100],
      positionAt: 5000,
    });
    expect(typeof (record as { deviceId: string }).deviceId).toBe('string');
    expect(typeof (record as { deviceName: string }).deviceName).toBe('string');
  });

  test('a book that was never read publishes nothing', async () => {
    bookDataState.config = { ...read, progressUpdatedAt: undefined };
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalled());
    expect(pushDeviceRecord).not.toHaveBeenCalled();
  });

  test('a failed device record never fails the progress push', async () => {
    pushDeviceRecord.mockRejectedValueOnce(new Error('nope'));
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushDeviceRecord).toHaveBeenCalled());
    expect(pushBookConfig).toHaveBeenCalled();
  });

  test('the devices event lists every device, marking which one this is', async () => {
    const devices = [
      { schemaVersion: 1, deviceId: 'k', deviceName: 'Kindle', fraction: 0.7, positionAt: 9000 },
    ];
    pullDeviceRecords.mockResolvedValue(devices);
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalled());
    await act(async () => {
      await eventDispatcher.dispatch('show-sync-devices', { bookKey: 'h1-view1' });
    });
    await waitFor(() => expect(result.current.deviceList?.loading).toBe(false));
    const list = result.current.deviceList!;
    // The Kindle's record, plus this device's own row from the live position.
    expect(list.devices.map((d) => d.deviceId)).toEqual(['k', list.thisDeviceId]);
    expect(list.devices[0]).toEqual(devices[0]);
    expect(list.devices[1]).toMatchObject({ fraction: 0.3, positionAt: 5000 });
    act(() => result.current.closeDeviceList());
    expect(result.current.deviceList).toBeNull();
  });

  test('says so when the list cannot be read', async () => {
    pullDeviceRecords.mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalled());
    await act(async () => {
      await eventDispatcher.dispatch('show-sync-devices', { bookKey: 'h1-view1' });
    });
    await waitFor(() => expect(result.current.deviceList?.loading).toBe(false));
    expect(result.current.deviceList?.failed).toBe(true);
  });

  test("another book's request is ignored", async () => {
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalled());
    await act(async () => {
      await eventDispatcher.dispatch('show-sync-devices', { bookKey: 'other-view' });
    });
    expect(result.current.deviceList).toBeNull();
  });
});

describe('useFileSync characters of Read Aloud', () => {
  const ttsRoles = {
    enabled: true,
    characters: [{ id: 't', name: 'Tom', aliases: [], voices: { en: 'guy' } }],
    updatedAt: 200,
  };

  test('those a peer set up reach the open book, and stay in the stored config', async () => {
    routing.backends = ['webdav'];
    readerState.viewSettings = { defaultFontSize: 14 };
    readBookConfig.mockResolvedValueOnce(
      remoteConfig({ updatedAt: 0, viewSettings: { ttsRoles } } as unknown as BookConfig),
    );

    renderHook(() => useFileSync('h1-view1'));

    await waitFor(() => expect(saveConfigMock).toHaveBeenCalled());
    expect(setViewSettingsMock).toHaveBeenCalledExactlyOnceWith('h1-view1', {
      defaultFontSize: 14,
      ttsRoles,
    });
    expect(bookDataState.config.viewSettings).toMatchObject({ ttsRoles });
  });

  test('changing them pushes them without a page turn', async () => {
    vi.useFakeTimers();
    try {
      routing.backends = ['webdav'];
      readerState.viewSettings = {};
      const { rerender } = renderHook(() => useFileSync('h1-view1'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      const pushes = pushBookConfig.mock.calls.length;
      expect(pushes).toBeGreaterThan(0);

      readerState.viewSettings = { ttsRoles };
      rerender();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });

      expect(pushBookConfig).toHaveBeenCalledTimes(pushes + 1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a book opened here for the first time', () => {
  const firstPage = 'epubcfi(/6/2!/4,/2,/6)';
  const nextPage = 'epubcfi(/6/2!/4,/8,/12)';
  beforeEach(() => {
    routing.backends = ['webdav'];
    const positionTime = { location: firstPage, at: 3000, isFirst: true } as const;
    bookDataState.config = { updatedAt: 3000, location: firstPage, positionTime };
  });

  test('does not send its first page when the place of another device could not be read', async () => {
    readBookConfig.mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(readBookConfig).toHaveBeenCalledTimes(1));
    await act(async () => result.current.pushNow());
    expect(pushBookConfig).not.toHaveBeenCalled();

    setConfigMock('h1-view1', { location: nextPage });
    await act(async () => result.current.pushNow());
    expect(pushBookConfig).toHaveBeenCalledTimes(1);
  });

  test('sends its first page when no other device has a place', async () => {
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(1));
  });

  test('sends it after a later pull finds no other place either', async () => {
    readBookConfig.mockRejectedValueOnce(new Error('offline'));
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushBookCover).toHaveBeenCalled());
    expect(pushBookConfig).not.toHaveBeenCalled();
    await act(async () => void eventDispatcher.dispatch('pull-file-sync', { bookKey: 'h1-view1' }));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(1));
  });

  test('sends it there too after a backend that worked at once', async () => {
    routing.backends = ['webdav', 'gdrive'];
    readBookConfig.mockRejectedValueOnce(new Error('offline'));
    renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(saveSettingsMock).toHaveBeenCalled());
    expect(pushBookConfig).toHaveBeenCalledTimes(1);
    await act(async () => void eventDispatcher.dispatch('pull-file-sync', { bookKey: 'h1-view1' }));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(3));
  });

  test('sends it after a slow pull of a config without a place', async () => {
    const read = Promise.withResolvers<RemoteBookConfig>();
    readBookConfig.mockReturnValueOnce(read.promise);
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(readBookConfig).toHaveBeenCalledTimes(1));
    await act(async () => result.current.pushNow());
    expect(pushBookConfig).not.toHaveBeenCalled();
    read.resolve(remoteConfig({ updatedAt: 0 }));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(1));
  });

  test('does not send it before the place it has read is merged', async () => {
    routing.backends = ['webdav', 'gdrive'];
    const elsewhere = 'epubcfi(/6/16!/4,/2,/8)';
    const second = Promise.withResolvers<null>();
    readBookConfig
      .mockResolvedValueOnce(remoteConfig({ updatedAt: 2000, location: elsewhere }))
      .mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(readBookConfig).toHaveBeenCalledTimes(2));
    await act(async () => result.current.pushNow());
    expect(pushBookConfig).not.toHaveBeenCalled();

    second.resolve(null);
    await waitFor(() => expect(bookDataState.config.location).toBe(elsewhere));
  });

  test('sends the place merged while an upload to another backend was running', async () => {
    routing.backends = ['webdav', 'gdrive'];
    const { settings } = settingsState;
    settingsState.settings = { ...settings, webdav: { ...settings.webdav, strategy: 'send' } };
    const elsewhere = 'epubcfi(/6/16!/4,/2,/8)';
    const read = Promise.withResolvers<RemoteBookConfig>();
    const upload = Promise.withResolvers<undefined>();
    readBookConfig.mockReturnValueOnce(read.promise);
    pushBookConfig.mockReturnValueOnce(upload.promise);
    const { result } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(readBookConfig).toHaveBeenCalledTimes(1));
    const pushing = result.current.pushNow();
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalled());
    expect(pushBookConfig.mock.lastCall![1].location).toBe(firstPage);

    read.resolve(remoteConfig({ updatedAt: 2000, location: elsewhere }));
    await waitFor(() => expect(bookDataState.config.location).toBe(elsewhere));
    upload.resolve(undefined);
    await act(async () => pushing);
    expect(pushBookConfig.mock.lastCall![1].location).toBe(elsewhere);
  });

  test('does not send it to another server before reading that one', async () => {
    const { result, rerender } = renderHook(() => useFileSync('h1-view1'));
    await waitFor(() => expect(pushBookConfig).toHaveBeenCalledTimes(1));
    const { settings } = settingsState;
    const webdav = { ...settings.webdav, serverUrl: 'https://other.example' };
    settingsState.settings = { ...settings, webdav };
    rerender();
    await waitFor(() => expect(FileSyncEngine).toHaveBeenCalledTimes(2));
    await act(async () => result.current.pushNow());
    expect(pushBookConfig).toHaveBeenCalledTimes(1);
  });
});
