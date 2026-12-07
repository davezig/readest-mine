// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';

import type { Book, BookConfig } from '@/types/book';
import { FileSyncEngine } from '@/services/sync/file/engine';
import type { FileSyncProvider } from '@/services/sync/file/provider';
import type { LocalStore } from '@/services/sync/file/localStore';

const HASH = '33333333333333333333333333333333';
const PATH = `/Readest/books/${HASH}/config.json`;
const book: Book = {
  hash: HASH,
  metaHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  format: 'EPUB',
  title: 'T',
  author: 'A',
  createdAt: 1,
  updatedAt: 1,
};
const local: BookConfig = { updatedAt: 1, progress: [1, 100], location: 'start', xpointer: '' };

const provider = (remote: string | null) => {
  const writes: string[] = [];
  const p: FileSyncProvider = {
    rootPath: '/',
    readText: async (path) => (path === PATH ? remote : null),
    readBinary: async () => null,
    head: async () => null,
    list: async () => [],
    writeText: async (path, body) => {
      if (path === PATH) writes.push(body);
    },
    writeBinary: async () => {},
    ensureDir: async () => {},
    deleteDir: async () => {},
  };
  return { p, writes };
};

const remote = (extra: object = {}) =>
  JSON.stringify({
    schemaVersion: 1,
    bookHash: HASH,
    config: { updatedAt: 500, progress: [52, 100], location: 'far', xpointer: '' },
    booknotes: [],
    writerDeviceId: 'kindle',
    writerVersion: 'koreader-webdav-1',
    updatedAt: 500,
    ...extra,
  });

describe('device names in the synced file', () => {
  test('a push writes this device name beside its id', async () => {
    const { p, writes } = provider(null);
    await new FileSyncEngine(p, {} as LocalStore).pushBookConfig(book, local, 'phone', {
      deviceName: 'My phone',
    });
    expect(JSON.parse(writes[0]!)).toMatchObject({
      writerDeviceId: 'phone',
      writerDeviceName: 'My phone',
    });
  });

  test('a pull reports the name of the device whose position won', async () => {
    const { p } = provider(remote({ writerDeviceName: 'Kindle' }));
    const result = await new FileSyncEngine(p, {} as LocalStore).pullBookConfig(book, local);
    expect(result.remoteDeviceName).toBe('Kindle');
  });

  test('a remote without a name reports none', async () => {
    const { p } = provider(remote());
    const result = await new FileSyncEngine(p, {} as LocalStore).pullBookConfig(book, local);
    expect(result.remoteDeviceName).toBeUndefined();
  });
});
