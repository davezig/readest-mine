import type { BookConfig } from '@/types/book';
import { buildBookDirPath } from './layout';

/**
 * Fork: where each device is in a book.
 *
 * The shared config.json keeps only the newest writer's position, so it can't
 * say who else reads the book. Each device therefore writes its own small file,
 * `<book dir>/devices/<deviceId>.json`, and only ever its own, so devices never
 * overwrite one another. Any device can list them all.
 */
export interface DeviceRecord {
  schemaVersion: 1;
  deviceId: string;
  /** The device's own name, when it has one. */
  deviceName?: string;
  /** How far through the book it is, 0..1. */
  fraction: number;
  progress?: [number, number];
  /** When it last turned a page (ms). */
  positionAt: number;
}

const ID_PATTERN = /^[\w-]+$/;

export const buildDevicesDirPath = (rootPath: string, bookHash: string): string =>
  `${buildBookDirPath(rootPath, bookHash)}/devices`;

export const buildDevicePath = (rootPath: string, bookHash: string, deviceId: string): string =>
  `${buildDevicesDirPath(rootPath, bookHash)}/${deviceId}.json`;

/** This device's record, or null before it has a position and a page turn to report. */
export const buildDeviceRecord = (
  deviceId: string,
  deviceName: string | undefined,
  config: BookConfig,
): DeviceRecord | null => {
  const progress = config.progress;
  if (!progress || !(progress[1] > 0) || !config.progressUpdatedAt) return null;
  const name = deviceName?.trim();
  return {
    schemaVersion: 1,
    deviceId,
    ...(name ? { deviceName: name } : {}),
    fraction: Math.min(1, Math.max(0, progress[0] / progress[1])),
    progress: [progress[0], progress[1]],
    positionAt: config.progressUpdatedAt,
  };
};

export const parseDeviceRecord = (raw: string | null): DeviceRecord | null => {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<DeviceRecord>;
    if (
      !value ||
      value.schemaVersion !== 1 ||
      typeof value.deviceId !== 'string' ||
      !ID_PATTERN.test(value.deviceId) ||
      typeof value.fraction !== 'number' ||
      !(value.fraction >= 0 && value.fraction <= 1) ||
      typeof value.positionAt !== 'number'
    ) {
      return null;
    }
    return value as DeviceRecord;
  } catch {
    return null;
  }
};

export const isDeviceFileName = (name: string): string | null => {
  const id = name.match(/^(.+)\.json$/)?.[1];
  return id && ID_PATTERN.test(id) ? id : null;
};

/** One row per device (its latest reading), the most recently read first. */
export const mergeDeviceLists = (records: DeviceRecord[]): DeviceRecord[] => {
  const latest = new Map<string, DeviceRecord>();
  for (const record of records) {
    const known = latest.get(record.deviceId);
    if (!known || record.positionAt > known.positionAt) latest.set(record.deviceId, record);
  }
  return [...latest.values()].sort((a, b) => b.positionAt - a.positionAt);
};

export const sameDeviceRecord = (a: DeviceRecord | undefined, b: DeviceRecord): boolean =>
  !!a &&
  a.deviceId === b.deviceId &&
  a.deviceName === b.deviceName &&
  a.fraction === b.fraction &&
  a.positionAt === b.positionAt;
