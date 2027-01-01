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

  test("the book's own CSS and characters travel while the remote position stays", async () => {
    const styles = { userStylesheet: 'p{}', userUIStylesheet: '', userStylesheetsUpdatedAt: 9 };
    const ttsRoles = { updatedAt: 9 } as never;
    const local = { ...unread, booknotes: [], viewSettings: { ...styles, ttsRoles } };
    const [written] = await push(remoteJson, local);
    expect(written.config).toMatchObject({ location: 'far', updatedAt: 500 });
    expect(written).toMatchObject({ userStylesheets: styles, ttsRoles });

    // Newer ones there are left alone, and nothing is written for older ones here.
    const newer = { ...JSON.parse(remoteJson), ttsRoles: { updatedAt: 10 } };
    newer.userStylesheets = { ...styles, userStylesheetsUpdatedAt: 10 };
    expect(await push(JSON.stringify(newer), local)).toHaveLength(0);
  });

  describe('furthest position', () => {
    const farther = { epoch: 0, fraction: 0.8, reachedAt: 900, deviceId: 'phone' };
    const shorter = { epoch: 0, fraction: 0.3, reachedAt: 900, deviceId: 'phone' };
    const withFurthest = (furthest: object) =>
      JSON.stringify({
        ...JSON.parse(remoteJson),
        config: { ...JSON.parse(remoteJson).config, furthest },
      });

    test('a further place read is written even while the remote position is kept', async () => {
      const [written] = await push(remoteJson, {
        ...unread,
        booknotes: [note('remote-note')],
        furthest: farther,
      });
      expect(written.config).toMatchObject({ location: 'far', updatedAt: 500, furthest: farther });
    });

    test('a shorter local furthest never replaces the remote one', async () => {
      const remote = withFurthest(farther);
      const [written] = await push(remote, {
        ...unread,
        progressUpdatedAt: 700,
        furthest: shorter,
      });
      expect(written.config.furthest).toEqual(farther);
      expect(written.config.location).toBe('start');
    });

    test('writes nothing when neither the position, the notes nor the furthest has news', async () => {
      const remote = withFurthest(farther);
      const written = await push(remote, {
        ...unread,
        booknotes: [note('remote-note')],
        furthest: shorter,
      });
      expect(written).toHaveLength(0);
    });

    test('the send-only strategy writes its own furthest', async () => {
      const [written] = await push(
        withFurthest(farther),
        { ...unread, furthest: shorter },
        { blind: true },
      );
      expect(written.config.furthest).toEqual(shorter);
    });
  });

  test('with no remote file the local position is written with its clock', async () => {
    const [written] = await push(null, { ...unread, progressUpdatedAt: 300 });
    expect(written.config).toMatchObject({ location: 'start', updatedAt: 300 });
  });
});
