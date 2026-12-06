// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';

import type { Book, BookConfig } from '@/types/book';
import { FileSyncEngine } from '@/services/sync/file/engine';
import type { FileSyncProvider } from '@/services/sync/file/provider';
import type { LocalStore } from '@/services/sync/file/localStore';

/**
 * Fork: KOReader over WebDAV. The koplugin writes a book's position as an
 * xpointer only, with no CFI. The engine flags such a winning position as
 * `remoteXPointer` so the reader can convert it against the open book.
 */

const HASH = '11111111111111111111111111111111';
const LOCAL_CFI = 'epubcfi(/6/4!/4/2/1:0)';
const KO_XP = '/body/DocFragment[3]/body/div/p[5]/text().12';

const book: Book = {
  hash: HASH,
  metaHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  format: 'EPUB',
  title: 'T',
  author: 'A',
  createdAt: 1,
  updatedAt: 1,
};

const remoteJson = (config: Record<string, unknown>, writerVersion = 'koreader-webdav-1') =>
  JSON.stringify({
    schemaVersion: 1,
    bookHash: HASH,
    config,
    booknotes: [],
    writerDeviceId: 'kindle',
    writerVersion,
    updatedAt: config['updatedAt'],
  });

const provider = (remote: string | null): FileSyncProvider => ({
  rootPath: '/',
  readText: async (path) => (path === `/Readest/books/${HASH}/config.json` ? remote : null),
  readBinary: async () => null,
  head: async () => null,
  list: async () => [],
  writeText: async () => {},
  writeBinary: async () => {},
  ensureDir: async () => {},
  deleteDir: async () => {},
});

const fakeStore = {} as LocalStore;

const pull = (remote: string | null, local: BookConfig) =>
  new FileSyncEngine(provider(remote), fakeStore).pullBookConfig(book, local);

const local = (updatedAt: number, extra: Partial<BookConfig> = {}): BookConfig =>
  ({
    updatedAt,
    progressUpdatedAt: updatedAt,
    location: LOCAL_CFI,
    progress: [5, 100],
    ...extra,
  }) as BookConfig;

describe('FileSyncEngine.pullBookConfig with a KOReader position', () => {
  test('flags a newer xpointer-only position for conversion', async () => {
    const result = await pull(remoteJson({ updatedAt: 200, xpointer: KO_XP }), local(100));
    expect(result.remoteXPointer).toBe(KO_XP);
    expect(result.changed).toBe(true);
    // The CFI is still this device's until the reader converts the xpointer.
    expect(result.mergedConfig?.location).toBe(LOCAL_CFI);
    expect(result.mergedConfig?.xpointer).toBe(KO_XP);
  });

  test('ignores an older KOReader position', async () => {
    const result = await pull(remoteJson({ updatedAt: 50, xpointer: KO_XP }), local(100));
    expect(result.remoteXPointer).toBeUndefined();
    expect(result.mergedConfig?.location).toBe(LOCAL_CFI);
  });

  test("doesn't flag a Readest write, which carries its own CFI", async () => {
    const remote = remoteJson(
      { updatedAt: 200, location: 'epubcfi(/6/8!/4/2/1:0)', xpointer: KO_XP },
      'readest-webdav-1',
    );
    const result = await pull(remote, local(100));
    expect(result.remoteXPointer).toBeUndefined();
    expect(result.mergedConfig?.location).toBe('epubcfi(/6/8!/4/2/1:0)');
  });

  test("doesn't convert a position this device already took", async () => {
    // After the first pull the merge copied the stamp and xpointer here.
    const result = await pull(
      remoteJson({ updatedAt: 200, xpointer: KO_XP }),
      local(200, { xpointer: KO_XP }),
    );
    expect(result.remoteXPointer).toBeUndefined();
  });

  test('converts again when KOReader re-sends the same spot later', async () => {
    const result = await pull(
      remoteJson({ updatedAt: 300, xpointer: KO_XP }),
      local(200, { xpointer: KO_XP }),
    );
    expect(result.remoteXPointer).toBe(KO_XP);
  });
});
