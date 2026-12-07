// @vitest-environment node
import { describe, expect, test } from 'vitest';
import {
  SYNC_ASK_DISTANCE,
  defaultDeviceName,
  deviceLabel,
  needsSyncChoice,
} from '@/services/sync/file/conflict';

describe('needsSyncChoice', () => {
  test('a small step forward is applied without asking', () => {
    expect(needsSyncChoice(0.4, 0.4 + SYNC_ASK_DISTANCE / 2)).toBe(false);
    expect(needsSyncChoice(0.4, 0.4 + SYNC_ASK_DISTANCE)).toBe(false);
  });
  test('a move forward of more than the distance asks', () => {
    expect(needsSyncChoice(0.4, 0.4 + SYNC_ASK_DISTANCE + 0.01)).toBe(true);
  });
  test('a move backward asks', () => {
    expect(needsSyncChoice(0.5, 0.3)).toBe(true);
  });
  test('a book still at the start with the remote far ahead asks', () => {
    expect(needsSyncChoice(0, 0.8)).toBe(true);
    expect(needsSyncChoice(undefined, 0.8)).toBe(true);
  });
  test('the same place does not ask', () => {
    expect(needsSyncChoice(0.5, 0.5)).toBe(false);
  });
  test('an unknown remote place does not ask', () => {
    expect(needsSyncChoice(0.5, undefined)).toBe(false);
  });
});

describe('device names', () => {
  test('default name carries the platform', () => {
    expect(defaultDeviceName('android')).toBe('Readest (Android)');
    expect(defaultDeviceName('macos')).toBe('Readest (macOS)');
    expect(defaultDeviceName('unknown')).toBe('Readest');
  });
  test('the label falls back to a generic one', () => {
    expect(deviceLabel('Boox', 'another device')).toBe('Boox');
    expect(deviceLabel('  ', 'another device')).toBe('another device');
    expect(deviceLabel(undefined, 'another device')).toBe('another device');
  });
});
