/**
 * Fork: when a pulled position needs the reader's say before it moves them.
 *
 * A small step forward is what normal syncing looks like and is applied
 * quietly. A move backward, a long jump forward, or a book still at its start
 * while another device is far ahead (a fresh install, a first open) is asked
 * about instead, so sync never silently drags the reader somewhere surprising.
 */

/** The largest forward move, as a fraction of the book, applied without asking. */
export const SYNC_ASK_DISTANCE = 0.03;

/** Below this a book counts as not started, whatever its exact page. */
const AT_START = 0.01;

export const needsSyncChoice = (local: number | undefined, remote: number | undefined): boolean => {
  if (remote === undefined) return false;
  const here = local ?? 0;
  if (remote === here) return false;
  if (remote < here) return true;
  if (here < AT_START && remote > AT_START) return true;
  return remote - here > SYNC_ASK_DISTANCE + 1e-9;
};

const PLATFORM_NAMES: Record<string, string> = {
  ios: 'iOS',
  android: 'Android',
  macos: 'macOS',
  windows: 'Windows',
  linux: 'Linux',
};

/** The name a device gets until its owner renames it. */
export const defaultDeviceName = (platform: string): string =>
  PLATFORM_NAMES[platform] ? `Readest (${PLATFORM_NAMES[platform]})` : 'Readest';

/** A device name for display, or `fallback` when the other side never sent one. */
export const deviceLabel = (name: string | undefined, fallback: string): string =>
  name?.trim() ? name.trim() : fallback;
