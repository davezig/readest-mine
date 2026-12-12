// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';

import type { Book, BookConfig } from '@/types/book';
import { FileSyncEngine } from '@/services/sync/file/engine';
import type { FileEntry, FileSyncProvider } from '@/services/sync/file/provider';
import type { LocalStore } from '@/services/sync/file/localStore';
import {
  buildDeviceRecord,
  buildDevicePath,
  mergeDeviceLists,
  parseDeviceRecord,
} from '@/services/sync/file/devices';

/**
 * Fork: every device writes its own small file per book, so the others can show
 * who is reading it and how far along each one is. A device only writes its own
 * file, so they never overwrite each other.
 */

const HASH = '44444444444444444444444444444444';
const OTHER = '55555555555555555555555555555555';
const META = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const book: Book = {
  hash: HASH,
  metaHash: META,
  format: 'EPUB',
  title: 'T',
  author: 'A',
  createdAt: 1,
  updatedAt: 1,
};

const read: BookConfig = {
  updatedAt: 9,
  progress: [30, 100],
  location: 'loc',
  progressUpdatedAt: 5000,
  booknotes: [],
};

describe('buildDeviceRecord', () => {
  test('records where the device is, with its name and the time of its last page turn', () => {
    expect(buildDeviceRecord('d1', ' Phone ', read)).toEqual({
      schemaVersion: 1,
      deviceId: 'd1',
      deviceName: 'Phone',
      fraction: 0.3,
      progress: [30, 100],
      positionAt: 5000,
    });
  });
  test('nothing to record before a page was turned or without a position', () => {
    expect(buildDeviceRecord('d1', 'Phone', { ...read, progressUpdatedAt: undefined })).toBeNull();
    expect(buildDeviceRecord('d1', 'Phone', { ...read, progress: undefined })).toBeNull();
  });
  test('leaves out a blank name', () => {
    expect('deviceName' in buildDeviceRecord('d1', '  ', read)!).toBe(false);
  });
});

describe('parseDeviceRecord', () => {
  test('reads a record back and rejects anything unusable', () => {
    const record = buildDeviceRecord('d1', 'Phone', read)!;
    expect(parseDeviceRecord(JSON.stringify(record))).toEqual(record);
    expect(parseDeviceRecord(null)).toBeNull();
    expect(parseDeviceRecord('nope')).toBeNull();
    expect(parseDeviceRecord(JSON.stringify({ ...record, fraction: 2 }))).toBeNull();
    expect(parseDeviceRecord(JSON.stringify({ ...record, deviceId: '' }))).toBeNull();
    expect(parseDeviceRecord(JSON.stringify({ ...record, schemaVersion: 9 }))).toBeNull();
  });
});

describe('mergeDeviceLists', () => {
  const rec = (deviceId: string, fraction: number, positionAt: number) => ({
    schemaVersion: 1 as const,
    deviceId,
    fraction,
    positionAt,
  });
  test('one row per device, the latest reading, newest first', () => {
    const merged = mergeDeviceLists([rec('a', 0.1, 100), rec('b', 0.5, 300), rec('a', 0.2, 200)]);
    expect(merged.map((d) => [d.deviceId, d.fraction])).toEqual([
      ['b', 0.5],
      ['a', 0.2],
    ]);
  });
});

const fakeProvider = (files: Record<string, string>) => {
  const written: Record<string, string> = {};
  const provider: FileSyncProvider = {
    rootPath: '/',
    readText: async (path) => files[path] ?? null,
    readBinary: async () => null,
    head: async () => null,
    list: async (dir): Promise<FileEntry[]> =>
      Object.keys(files)
        .filter((p) => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map((p) => ({ name: p.split('/').pop()!, path: p, isDirectory: false })),
    writeText: async (path, body) => {
      written[path] = body;
    },
    writeBinary: async () => {},
    ensureDir: async () => {},
    deleteDir: async () => {},
  };
  return { provider, written };
};
const engineOf = (files: Record<string, string>) => {
  const { provider, written } = fakeProvider(files);
  return { engine: new FileSyncEngine(provider, {} as LocalStore), written };
};

describe('FileSyncEngine device records', () => {
  test('a device writes only its own file', async () => {
    const { engine, written } = engineOf({});
    const record = buildDeviceRecord('d1', 'Phone', read)!;
    await engine.pushDeviceRecord(book, record);
    expect(Object.keys(written)).toEqual([buildDevicePath('/', HASH, 'd1')]);
    expect(JSON.parse(written[buildDevicePath('/', HASH, 'd1')]!)).toEqual(record);
  });

  test('an unchanged record is not written twice in a session', async () => {
    const { engine, written } = engineOf({});
    const record = buildDeviceRecord('d1', 'Phone', read)!;
    await engine.pushDeviceRecord(book, record);
    for (const k of Object.keys(written)) delete written[k];
    await engine.pushDeviceRecord(book, record);
    expect(Object.keys(written)).toHaveLength(0);
    await engine.pushDeviceRecord(book, { ...record, fraction: 0.4, positionAt: 6000 });
    expect(Object.keys(written)).toHaveLength(1);
  });

  test('pulls every device of this book, newest first, skipping unreadable files', async () => {
    const a = buildDeviceRecord('a', 'Phone', read)!;
    const b = buildDeviceRecord('b', 'Kindle', {
      ...read,
      progress: [70, 100],
      progressUpdatedAt: 9000,
    })!;
    const { engine } = engineOf({
      [buildDevicePath('/', HASH, 'a')]: JSON.stringify(a),
      [buildDevicePath('/', HASH, 'b')]: JSON.stringify(b),
      [buildDevicePath('/', HASH, 'junk')]: 'not json',
    });
    const devices = await engine.pullDeviceRecords(book);
    expect(devices.map((d) => d.deviceId)).toEqual(['b', 'a']);
  });

  test('also lists the devices of paired copies', async () => {
    const mine = buildDeviceRecord('a', 'Phone', read)!;
    const theirs = buildDeviceRecord('k', 'Kindle', { ...read, progressUpdatedAt: 9000 })!;
    const { engine } = engineOf({
      [buildDevicePath('/', HASH, 'a')]: JSON.stringify(mine),
      [buildDevicePath('/', OTHER, 'k')]: JSON.stringify(theirs),
      [`/Readest/pairs/${META}/${OTHER}.json`]: JSON.stringify({
        schemaVersion: 1,
        bookHash: OTHER,
        metaHash: META,
        contentFingerprint: 'fp',
        updatedAt: 1,
      }),
    });
    const devices = await engine.pullDeviceRecords(book, { contentFingerprint: 'fp' });
    expect(devices.map((d) => d.deviceId)).toEqual(['k', 'a']);
  });

  test('an unpaired copy with another fingerprint is left out', async () => {
    const theirs = buildDeviceRecord('k', 'Kindle', read)!;
    const { engine } = engineOf({
      [buildDevicePath('/', OTHER, 'k')]: JSON.stringify(theirs),
      [`/Readest/pairs/${META}/${OTHER}.json`]: JSON.stringify({
        schemaVersion: 1,
        bookHash: OTHER,
        metaHash: META,
        contentFingerprint: 'different',
        updatedAt: 1,
      }),
    });
    expect(await engine.pullDeviceRecords(book, { contentFingerprint: 'fp' })).toEqual([]);
  });
});
