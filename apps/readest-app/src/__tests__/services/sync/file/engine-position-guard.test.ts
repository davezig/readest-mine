// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';

import type { Book, BookConfig, BookNote } from '@/types/book';
import { FileSyncEngine } from '@/services/sync/file/engine';
import type { FileSyncProvider } from '@/services/sync/file/provider';
import type { LocalStore } from '@/services/sync/file/localStore';

/**
 * Fork: a push must not replace a position another device wrote after this
 * device's last page turn. Opening a book on a fresh install pushed its page 0
 * over the position the Kindle had reached, because the push wrote the local
 * config without looking at the remote file.
 */

const HASH = '22222222222222222222222222222222';
const CONFIG_PATH = `/Readest/books/${HASH}/config.json`;

const book: Book = {
  hash: HASH,
  metaHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  format: 'EPUB',
  title: 'T',
  author: 'A',
  createdAt: 1,
  updatedAt: 1,
};

const note = (id: string): BookNote =>
  ({ id, type: 'annotation', cfi: `c-${id}`, note: '', createdAt: 1, updatedAt: 1 }) as BookNote;

const remoteJson = JSON.stringify({
  schemaVersion: 1,
  bookHash: HASH,
  config: { updatedAt: 500, progress: [52, 100], location: 'far', xpointer: '/body/far' },
  booknotes: [note('remote-note')],
  writerDeviceId: 'kindle',
  writerVersion: 'koreader-webdav-1',
  updatedAt: 500,
});

const fakeProvider = (remote: string | null) => {
  const writes: string[] = [];
  const provider: FileSyncProvider = {
    rootPath: '/',
    readText: async (path) => (path === CONFIG_PATH ? remote : null),
    readBinary: async () => null,
    head: async () => null,
    list: async () => [],
    writeText: async (path, body) => {
      if (path === CONFIG_PATH) writes.push(body);
    },
    writeBinary: async () => {},
    ensureDir: async () => {},
    deleteDir: async () => {},
  };
  return { provider, writes };
};

const push = async (remote: string | null, config: BookConfig, options?: { blind?: boolean }) => {
  const { provider, writes } = fakeProvider(remote);
  await new FileSyncEngine(provider, {} as LocalStore).pushBookConfig(
    book,
    config,
    'phone',
    options,
  );
  return writes.map((w) => JSON.parse(w));
};

const unread: BookConfig = {
  updatedAt: 9999, // stamped when the book opened
  progress: [1, 100],
  location: 'start',
  xpointer: '',
  booknotes: [note('local-note')],
};

describe('FileSyncEngine.pushBookConfig position guard', () => {
  test('a book opened but not read leaves the remote position in place', async () => {
    const [written] = await push(remoteJson, unread);
    expect(written.config).toMatchObject({
      progress: [52, 100],
      location: 'far',
      xpointer: '/body/far',
      updatedAt: 500,
    });
  });

  test('notes from both sides are kept when the remote position is kept', async () => {
    const [written] = await push(remoteJson, unread);
    expect(written.booknotes.map((n: BookNote) => n.id).sort()).toEqual([
      'local-note',
      'remote-note',
    ]);
  });

  test('a page turned after the remote write replaces the position', async () => {
    const [written] = await push(remoteJson, {
      ...unread,
      progressUpdatedAt: 700,
      progress: [60, 100],
      location: 'mine',
    });
    expect(written.config).toMatchObject({ progress: [60, 100], location: 'mine', updatedAt: 700 });
  });

  test('the send-only strategy stays authoritative and overwrites the remote position', async () => {
    const [written] = await push(remoteJson, unread, { blind: true });
    expect(written.config).toMatchObject({ location: 'start', progress: [1, 100] });
  });

  test('writes nothing when the remote position is kept and there are no notes to add', async () => {
    const written = await push(remoteJson, { ...unread, booknotes: [note('remote-note')] });
    expect(written).toHaveLength(0);
  });

  test('with no remote file the local position is written with its clock', async () => {
    const [written] = await push(null, { ...unread, progressUpdatedAt: 300 });
    expect(written.config).toMatchObject({ location: 'start', updatedAt: 300 });
  });
});
