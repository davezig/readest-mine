// @vitest-environment happy-dom
import { describe, expect, test, vi } from 'vitest';

import type { Book, BookConfig, BookNote } from '@/types/book';
import { FileSyncEngine } from '@/services/sync/file/engine';
import {
  FileSyncError,
  type FileEntry,
  type FileSyncProvider,
} from '@/services/sync/file/provider';
import type { LocalStore } from '@/services/sync/file/localStore';
import {
  bookHashFromPairEntryName,
  computeContentFingerprint,
  parsePairEntry,
} from '@/services/sync/file/pairing';
import { buildPairDirPath, buildPairFilePath } from '@/services/sync/file/layout';

/**
 * Fork: paired copies. Two files with the same metaHash and identical chapter
 * files (a ReadAloud EPUB3 and the same file with its audio removed) share
 * progress and notes through pointer files under `Readest/pairs/<metaHash>/`.
 */

const META = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const FULL = '11111111111111111111111111111111'; // ReadAloud with audio
const STRIPPED = '22222222222222222222222222222222'; // same file, audio removed
const OTHER = '33333333333333333333333333333333'; // different chapter files

const SECTIONS = [
  { id: 'OEBPS/ch1.xhtml', size: 1200 },
  { id: 'OEBPS/ch2.xhtml', size: 3400 },
];
const FP = computeContentFingerprint(SECTIONS)!;
const OTHER_FP = computeContentFingerprint([{ id: 'OEBPS/ch1.xhtml', size: 999 }])!;

const makeBook = (hash: string): Book => ({
  hash,
  metaHash: META,
  format: 'EPUB',
  title: 'Black House',
  author: 'A',
  createdAt: 1,
  updatedAt: 1,
});

const note = (id: string, updatedAt: number): BookNote =>
  ({ id, type: 'annotation', cfi: `epubcfi(/6/4!/4/${id})`, updatedAt }) as unknown as BookNote;

const configJson = (
  hash: string,
  updatedAt: number,
  location: string,
  booknotes: BookNote[] = [],
  extra: Record<string, unknown> = {},
) =>
  JSON.stringify({
    schemaVersion: 1,
    bookHash: hash,
    metaHash: META,
    config: { updatedAt, location, progress: [10, 100] },
    booknotes,
    writerDeviceId: `device-${hash.slice(0, 1)}`,
    writerVersion: 'readest-webdav-1',
    updatedAt,
    ...extra,
  });

const pairJson = (hash: string, fingerprint: string, metaHash = META) =>
  JSON.stringify({
    schemaVersion: 1,
    bookHash: hash,
    metaHash,
    contentFingerprint: fingerprint,
    updatedAt: 1,
  });

/** In-memory remote: a map of absolute path -> text, with directory listing. */
const memoryProvider = (
  files: Record<string, string>,
  overrides: Partial<FileSyncProvider> = {},
) => {
  const store = new Map(Object.entries(files));
  const provider: FileSyncProvider = {
    rootPath: '/',
    readText: async (path) => store.get(path) ?? null,
    readBinary: async () => null,
    head: async () => null,
    list: async (dir) => {
      const prefix = `${dir}/`;
      const entries: FileEntry[] = [];
      for (const path of store.keys()) {
        if (!path.startsWith(prefix)) continue;
        const name = path.slice(prefix.length);
        if (name.includes('/')) continue;
        entries.push({ name, path, isDirectory: false });
      }
      if (entries.length === 0) throw new FileSyncError('Directory not found', 'NOT_FOUND', 404);
      return entries;
    },
    writeText: async (path, body) => {
      store.set(path, body);
    },
    writeBinary: async () => {},
    ensureDir: async () => {},
    deleteDir: async () => {},
    ...overrides,
  };
  return { provider, store };
};

const fakeStore = (): LocalStore => ({
  loadConfig: async () => null,
  saveBookConfig: async () => {},
  loadBookFile: async () => null,
  resolveLocalBookPath: async () => null,
  saveBookFile: async () => {},
  prepareLocalBookPath: async () => '/local/dst',
  loadBookCover: async () => null,
  saveBookCover: async () => {},
  addBookToLibrary: async () => {},
  updateBookMetadata: async () => {},
  deleteBookLocally: async () => {},
  markBooksUploaded: async () => {},
});

const configPath = (hash: string) => `/Readest/books/${hash}/config.json`;
const pairPath = (hash: string) => buildPairFilePath('/', META, hash);

describe('computeContentFingerprint', () => {
  // The koplugin computes the same fingerprint in Lua and its spec checks this
  // exact value, so the two can't drift apart unnoticed.
  test('is md5 of "<path>\\t<size>" lines in reading order', () => {
    expect(FP).toBe('60a4591448f4e0bd56d8a8949f7939d9');
  });

  test('is the same for identical chapter lists', () => {
    expect(computeContentFingerprint(SECTIONS.map((s) => ({ ...s })))).toBe(FP);
  });

  test('changes when a chapter size changes', () => {
    const changed = [SECTIONS[0]!, { ...SECTIONS[1]!, size: 3401 }];
    expect(computeContentFingerprint(changed)).not.toBe(FP);
  });

  test('changes when the reading order changes', () => {
    expect(computeContentFingerprint([SECTIONS[1]!, SECTIONS[0]!])).not.toBe(FP);
  });

  test('is undefined without sections or with an unknown size', () => {
    expect(computeContentFingerprint(undefined)).toBeUndefined();
    expect(computeContentFingerprint([])).toBeUndefined();
    expect(computeContentFingerprint([{ id: 'a.xhtml', size: 0 }])).toBeUndefined();
  });
});

describe('pointer files', () => {
  test('pointer names map back to book hashes', () => {
    expect(bookHashFromPairEntryName(`${FULL}.json`)).toBe(FULL);
    expect(bookHashFromPairEntryName('notes.txt')).toBeNull();
    expect(bookHashFromPairEntryName('xyz.json')).toBeNull();
  });

  test('parsePairEntry rejects malformed pointers', () => {
    expect(parsePairEntry(pairJson(FULL, FP))).toMatchObject({ bookHash: FULL });
    expect(parsePairEntry('not json')).toBeNull();
    expect(parsePairEntry(JSON.stringify({ schemaVersion: 2 }))).toBeNull();
    expect(parsePairEntry(null)).toBeNull();
  });

  test('pushPairEntry writes the pointer once per engine', async () => {
    const writeText = vi.fn(async () => {});
    const { provider } = memoryProvider({}, { writeText });
    const engine = new FileSyncEngine(provider, fakeStore());

    await engine.pushPairEntry(makeBook(STRIPPED), { contentFingerprint: FP });
    await engine.pushPairEntry(makeBook(STRIPPED), { contentFingerprint: FP });

    expect(writeText).toHaveBeenCalledTimes(1);
    const [path, body] = writeText.mock.calls[0] as unknown as [string, string];
    expect(path).toBe(`${buildPairDirPath('/', META)}/${STRIPPED}.json`);
    expect(JSON.parse(body)).toMatchObject({
      schemaVersion: 1,
      bookHash: STRIPPED,
      metaHash: META,
      contentFingerprint: FP,
    });
  });

  test('pushPairEntry skips a book without a metaHash', async () => {
    const writeText = vi.fn(async () => {});
    const { provider } = memoryProvider({}, { writeText });
    const engine = new FileSyncEngine(provider, fakeStore());

    const book = { ...makeBook(STRIPPED), metaHash: undefined };
    await engine.pushPairEntry(book, { contentFingerprint: FP });

    expect(writeText).not.toHaveBeenCalled();
  });
});

describe('FileSyncEngine.pullBookConfig with pairing', () => {
  const pull = (
    files: Record<string, string>,
    local: BookConfig,
    // null = pairing off (undefined would fall back to the default).
    pairing: { contentFingerprint: string } | null = { contentFingerprint: FP },
    overrides: Partial<FileSyncProvider> = {},
  ) => {
    const { provider } = memoryProvider(files, overrides);
    return new FileSyncEngine(provider, fakeStore()).pullBookConfig(
      makeBook(STRIPPED),
      local,
      pairing ?? undefined,
    );
  };

  test('takes a newer position from the paired copy', async () => {
    const result = await pull(
      {
        [configPath(STRIPPED)]: configJson(STRIPPED, 100, 'epubcfi(/6/4!/4/2)'),
        [configPath(FULL)]: configJson(FULL, 200, 'epubcfi(/6/8!/4/10)'),
        [pairPath(STRIPPED)]: pairJson(STRIPPED, FP),
        [pairPath(FULL)]: pairJson(FULL, FP),
      },
      { updatedAt: 50, location: 'epubcfi(/6/2)', booknotes: [] } as BookConfig,
    );

    expect(result.applied).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.mergedConfig?.location).toBe('epubcfi(/6/8!/4/10)');
    expect(result.mergedConfig?.updatedAt).toBe(200);
  });

  test('keeps its own position when it is newer than the paired copy', async () => {
    const result = await pull(
      {
        [configPath(STRIPPED)]: configJson(STRIPPED, 300, 'epubcfi(/6/12)'),
        [configPath(FULL)]: configJson(FULL, 200, 'epubcfi(/6/8)'),
        [pairPath(FULL)]: pairJson(FULL, FP),
      },
      { updatedAt: 50, location: 'epubcfi(/6/2)', booknotes: [] } as BookConfig,
    );

    expect(result.mergedConfig?.location).toBe('epubcfi(/6/12)');
  });

  test('keeps the local position when it is the newest of all', async () => {
    const result = await pull(
      {
        [configPath(FULL)]: configJson(FULL, 200, 'epubcfi(/6/8)'),
        [pairPath(FULL)]: pairJson(FULL, FP),
      },
      {
        updatedAt: 500,
        progressUpdatedAt: 500,
        location: 'epubcfi(/6/20)',
        progress: [10, 100],
        booknotes: [],
      } as BookConfig,
    );

    expect(result.mergedConfig?.location).toBe('epubcfi(/6/20)');
    expect(result.changed).toBe(false);
  });

  test('applies the paired copy when this file has no remote config yet', async () => {
    const result = await pull(
      {
        [configPath(FULL)]: configJson(FULL, 200, 'epubcfi(/6/8)'),
        [pairPath(FULL)]: pairJson(FULL, FP),
      },
      { updatedAt: 50, location: 'epubcfi(/6/2)', booknotes: [] } as BookConfig,
    );

    expect(result.applied).toBe(true);
    expect(result.mergedConfig?.location).toBe('epubcfi(/6/8)');
    expect(result.remoteDeviceId).toBe('device-1');
  });

  test('ignores a copy with a different content fingerprint', async () => {
    const result = await pull(
      {
        [configPath(OTHER)]: configJson(OTHER, 900, 'epubcfi(/6/30)'),
        [pairPath(OTHER)]: pairJson(OTHER, OTHER_FP),
      },
      { updatedAt: 50, location: 'epubcfi(/6/2)', booknotes: [] } as BookConfig,
    );

    expect(result.applied).toBe(false);
  });

  test('ignores a pointer whose metaHash or hash does not match its path', async () => {
    const result = await pull(
      {
        [configPath(FULL)]: configJson(FULL, 900, 'epubcfi(/6/30)'),
        [pairPath(FULL)]: pairJson(OTHER, FP),
      },
      { updatedAt: 50, location: 'epubcfi(/6/2)', booknotes: [] } as BookConfig,
    );

    expect(result.applied).toBe(false);
  });

  test('does not look for copies when pairing is off', async () => {
    const list = vi.fn(async () => [] as FileEntry[]);
    const result = await pull(
      {
        [configPath(FULL)]: configJson(FULL, 900, 'epubcfi(/6/30)'),
        [pairPath(FULL)]: pairJson(FULL, FP),
      },
      { updatedAt: 50, location: 'epubcfi(/6/2)', booknotes: [] } as BookConfig,
      null,
      { list },
    );

    expect(list).not.toHaveBeenCalled();
    expect(result.applied).toBe(false);
  });

  test('unions notes from this file and the paired copy', async () => {
    const result = await pull(
      {
        [configPath(STRIPPED)]: configJson(STRIPPED, 100, 'epubcfi(/6/4)', [note('n1', 10)]),
        [configPath(FULL)]: configJson(FULL, 90, 'epubcfi(/6/4)', [note('n2', 20)]),
        [pairPath(FULL)]: pairJson(FULL, FP),
      },
      { updatedAt: 100, location: 'epubcfi(/6/4)', booknotes: [note('n0', 5)] } as BookConfig,
    );

    const ids = (result.mergedNotes ?? []).map((n) => n.id).sort();
    expect(ids).toEqual(['n0', 'n1', 'n2']);
    expect(result.changed).toBe(true);
  });

  test('carries a note deletion from the paired copy', async () => {
    const deleted = { ...note('n1', 30), deletedAt: 30 } as BookNote;
    const result = await pull(
      {
        [configPath(FULL)]: configJson(FULL, 90, 'epubcfi(/6/4)', [deleted]),
        [pairPath(FULL)]: pairJson(FULL, FP),
      },
      { updatedAt: 100, location: 'epubcfi(/6/4)', booknotes: [note('n1', 10)] } as BookConfig,
    );

    expect(result.mergedNotes?.find((n) => n.id === 'n1')?.deletedAt).toBe(30);
  });

  test("leaves out the paired copy's read-aloud packs", async () => {
    const result = await pull(
      {
        [configPath(FULL)]: configJson(FULL, 200, 'epubcfi(/6/8)', [], {
          ttsPacks: { webdav: { 'ch1-abc': 1 } },
        }),
        [pairPath(FULL)]: pairJson(FULL, FP),
      },
      { updatedAt: 50, location: 'epubcfi(/6/2)', booknotes: [] } as BookConfig,
    );

    expect(result.mergedConfig?.location).toBe('epubcfi(/6/8)');
    expect(result.mergedConfig?.ttsPacks).toBeUndefined();
  });

  test('falls back to its own config when the pairs directory is missing', async () => {
    const result = await pull(
      { [configPath(STRIPPED)]: configJson(STRIPPED, 100, 'epubcfi(/6/4)') },
      { updatedAt: 50, location: 'epubcfi(/6/2)', booknotes: [] } as BookConfig,
    );

    expect(result.applied).toBe(true);
    expect(result.mergedConfig?.location).toBe('epubcfi(/6/4)');
  });

  test('skips an unreadable paired copy but still applies the rest', async () => {
    const files = {
      [configPath(STRIPPED)]: configJson(STRIPPED, 100, 'epubcfi(/6/4)'),
      [pairPath(FULL)]: pairJson(FULL, FP),
    };
    const { provider } = memoryProvider(files);
    const readText = async (path: string) => {
      if (path === configPath(FULL)) throw new FileSyncError('boom', 'NETWORK');
      return provider.readText(path);
    };
    const result = await pull(
      files,
      { updatedAt: 50, location: 'epubcfi(/6/2)', booknotes: [] } as BookConfig,
      { contentFingerprint: FP },
      { readText },
    );

    expect(result.mergedConfig?.location).toBe('epubcfi(/6/4)');
  });

  test('an auth failure while listing copies still throws', async () => {
    const list = async () => {
      throw new FileSyncError('Authentication failed', 'AUTH_FAILED', 401);
    };
    const result = pull(
      { [configPath(STRIPPED)]: configJson(STRIPPED, 100, 'epubcfi(/6/4)') },
      { updatedAt: 50, location: 'epubcfi(/6/2)', booknotes: [] } as BookConfig,
      { contentFingerprint: FP },
      { list },
    );
    await expect(result).rejects.toMatchObject({ code: 'AUTH_FAILED' });
  });
});
