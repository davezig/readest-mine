import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isAbsOfflineAllowed,
  isAnkiAllowed,
  isCustomTranslatorAllowed,
  isCustomTTSAllowed,
  isNearbyPairingAllowed,
  isTTSCacheAllowed,
} from '@/utils/access';

// Fork: the client-side paywalls are off. Upstream's tests of them are listed
// in scripts/fork-known-failures.json.
const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
const freeToken = `${encode({ alg: 'none' })}.${encode({ plan: 'free' })}.sig`;

describe('paywalls the fork switches off', () => {
  beforeEach(() => {
    vi.stubEnv('SELF_HOSTED', '');
    vi.stubEnv('NEXT_PUBLIC_SELF_HOSTED', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['custom translators', isCustomTranslatorAllowed],
    ['custom TTS', isCustomTTSAllowed],
  ])('allows %s signed out and on the free plan', (_name, isAllowed) => {
    expect(isAllowed(null)).toBe(true);
    expect(isAllowed(freeToken)).toBe(true);
  });

  it.each([
    ['offline Read Aloud audio', isTTSCacheAllowed],
    ['Audiobookshelf downloads', isAbsOfflineAllowed],
    ['Anki', isAnkiAllowed],
    ['nearby pairing', isNearbyPairingAllowed],
  ])('allows %s on the free plan', (_name, isAllowed) => {
    expect(isAllowed('free', false)).toBe(true);
  });
});
