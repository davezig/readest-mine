import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isCustomTranslatorAllowed, isCustomTTSAllowed } from '@/utils/access';

// Fork: CUSTOM_TRANSLATOR_REQUIRES_PREMIUM is off. Upstream's tests of that
// paywall are listed in scripts/fork-known-failures.json.
const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
const token = (plan: string) => `${encode({ alg: 'none' })}.${encode({ plan })}.sig`;

describe('custom translator paywall switched off', () => {
  beforeEach(() => {
    vi.stubEnv('SELF_HOSTED', '');
    vi.stubEnv('NEXT_PUBLIC_SELF_HOSTED', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('allows custom translators signed out and on every plan', () => {
    expect(isCustomTranslatorAllowed(null)).toBe(true);
    expect(isCustomTranslatorAllowed(token('free'))).toBe(true);
    expect(isCustomTranslatorAllowed(token('plus'))).toBe(true);
  });

  it('leaves custom TTS premium', () => {
    expect(isCustomTTSAllowed(null)).toBe(false);
    expect(isCustomTTSAllowed(token('free'))).toBe(false);
    expect(isCustomTTSAllowed(token('plus'))).toBe(true);
  });
});
