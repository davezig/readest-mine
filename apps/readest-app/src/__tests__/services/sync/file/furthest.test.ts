// @vitest-environment node
import { describe, expect, test } from 'vitest';
import {
  FURTHEST_STEP_MAX,
  countsAsReading,
  mergeFurthest,
  normalizeFurthest,
} from '@/services/sync/file/furthest';
import type { FurthestPosition } from '@/types/book';

const at = (fraction: number, over: Partial<FurthestPosition> = {}): FurthestPosition => ({
  epoch: 0,
  fraction,
  reachedAt: 100,
  ...over,
});

describe('mergeFurthest', () => {
  test('keeps the larger fraction whichever side it is on', () => {
    expect(mergeFurthest(at(0.3), at(0.5))?.fraction).toBe(0.5);
    expect(mergeFurthest(at(0.5), at(0.3))?.fraction).toBe(0.5);
  });

  test('returns the one side that exists', () => {
    expect(mergeFurthest(undefined, at(0.4))?.fraction).toBe(0.4);
    expect(mergeFurthest(at(0.4), undefined)?.fraction).toBe(0.4);
    expect(mergeFurthest(undefined, undefined)).toBeUndefined();
  });

  test('a reset (higher epoch) replaces a larger fraction recorded before it', () => {
    const merged = mergeFurthest(at(0.9, { epoch: 1 }), at(0.2, { epoch: 2, reachedAt: 500 }));
    expect(merged).toMatchObject({ epoch: 2, fraction: 0.2 });
    expect(mergeFurthest(at(0.2, { epoch: 2 }), at(0.9, { epoch: 1 }))).toMatchObject({
      epoch: 2,
      fraction: 0.2,
    });
  });

  test('an equal fraction keeps the later record', () => {
    const merged = mergeFurthest(
      at(0.5, { reachedAt: 100, deviceId: 'a' }),
      at(0.5, { reachedAt: 200, deviceId: 'b' }),
    );
    expect(merged?.deviceId).toBe('b');
  });

  test('merging is the same in either order', () => {
    const a = at(0.5, { reachedAt: 100, deviceId: 'a' });
    const b = at(0.5, { reachedAt: 100, deviceId: 'b' });
    expect(mergeFurthest(a, b)).toEqual(mergeFurthest(b, a));
  });
});

describe('normalizeFurthest', () => {
  test('accepts a well-formed record', () => {
    expect(normalizeFurthest(at(0.4, { xpointer: '/body/p' }))).toMatchObject({ fraction: 0.4 });
  });

  test.each([
    ['not an object', 'x'],
    ['no fraction', { epoch: 0, reachedAt: 1 }],
    ['fraction above 1', at(1.5)],
    ['fraction below 0', at(-0.1)],
    ['NaN fraction', at(Number.NaN)],
  ])('drops %s', (_name, value) => {
    expect(normalizeFurthest(value)).toBeUndefined();
  });

  test('defaults a missing epoch to 0', () => {
    expect(normalizeFurthest({ fraction: 0.2, reachedAt: 5 })?.epoch).toBe(0);
  });
});

describe('countsAsReading', () => {
  test('a small step forward is reading', () => {
    expect(countsAsReading(0.4, 0.4 + FURTHEST_STEP_MAX / 2)).toBe(true);
  });

  test('a jump forward, as from the table of contents, is not', () => {
    expect(countsAsReading(0.1, 0.9)).toBe(false);
    expect(countsAsReading(0.4, 0.4 + FURTHEST_STEP_MAX * 2)).toBe(false);
  });

  test('going back or staying put is not', () => {
    expect(countsAsReading(0.5, 0.49)).toBe(false);
    expect(countsAsReading(0.5, 0.5)).toBe(false);
  });

  test('the first position after opening is not a step', () => {
    expect(countsAsReading(undefined, 0.5)).toBe(false);
  });
});
