import type { FurthestPosition } from '@/types/book';

/**
 * Fork: the furthest place read in a book, across devices.
 *
 * It is not the farthest position ever shown. Jumping to the end from the table
 * of contents, or dragging the progress bar, must not count, so a position only
 * becomes the furthest after the reader stays on it for FURTHEST_DWELL_MS, and
 * only when they reached it by turning pages (a step of at most
 * FURTHEST_STEP_MAX of the book) rather than by jumping.
 *
 * Devices merge it by taking the larger fraction, never by clock, so a position
 * that gets overwritten can't take it back. A reset ("furthest is here now")
 * raises `epoch`, and a higher epoch replaces everything before it.
 */

/** How long the reader must stay on a position for it to count as read. */
export const FURTHEST_DWELL_MS = 8_000;

/** The largest forward move, as a fraction of the book, that is still page turning. */
export const FURTHEST_STEP_MAX = 0.03;

/** A furthest record read from a synced file, or undefined when it isn't usable. */
export const normalizeFurthest = (raw: unknown): FurthestPosition | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Partial<FurthestPosition>;
  if (typeof value.fraction !== 'number' || !(value.fraction >= 0 && value.fraction <= 1)) {
    return undefined;
  }
  return {
    ...value,
    fraction: value.fraction,
    epoch: typeof value.epoch === 'number' ? value.epoch : 0,
    reachedAt: typeof value.reachedAt === 'number' ? value.reachedAt : 0,
  };
};

/**
 * The furthest of two records. Order doesn't matter: the same pair gives the
 * same answer on every device, which is what lets them converge.
 */
export const mergeFurthest = (
  a: FurthestPosition | undefined,
  b: FurthestPosition | undefined,
): FurthestPosition | undefined => {
  if (!a || !b) return a ?? b;
  if (a.epoch !== b.epoch) return a.epoch > b.epoch ? a : b;
  if (a.fraction !== b.fraction) return a.fraction > b.fraction ? a : b;
  if (a.reachedAt !== b.reachedAt) return a.reachedAt > b.reachedAt ? a : b;
  return (a.deviceId ?? '') >= (b.deviceId ?? '') ? a : b;
};

/** Whether moving from `previous` to `next` is turning pages forward, not a jump or a step back. */
export const countsAsReading = (previous: number | undefined, next: number): boolean =>
  previous !== undefined && next > previous && next - previous <= FURTHEST_STEP_MAX;

/** Whether two records say the same thing. */
export const sameFurthest = (
  a: FurthestPosition | undefined,
  b: FurthestPosition | undefined,
): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.epoch === b.epoch &&
    a.fraction === b.fraction &&
    a.reachedAt === b.reachedAt &&
    a.deviceId === b.deviceId);
