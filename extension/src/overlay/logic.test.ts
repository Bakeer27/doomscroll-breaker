import { describe, expect, it } from 'vitest';

import {
  createUnlockUntil,
  isDomainOverLimit,
  isValidUnlockSentence,
  UNLOCK_DURATION_MS,
} from './logic';

describe('unlock sentence validation', () => {
  it('accepts a meaningful sentence with at least 20 characters', () => {
    expect(isValidUnlockSentence('I will take a mindful break now.')).toBe(
      true,
    );
  });

  it('rejects short text, repeated characters, and repeated phrases', () => {
    expect(isValidUnlockSentence('Too short')).toBe(false);
    expect(isValidUnlockSentence('aaaaaaaaaaaaaaaaaaaa')).toBe(false);
    expect(isValidUnlockSentence('I choose to pause. I choose to pause.')).toBe(
      false,
    );
  });
});

describe('unlock timing and limit decisions', () => {
  it('creates a five-minute unlock deadline', () => {
    expect(createUnlockUntil(1_000)).toBe(1_000 + UNLOCK_DURATION_MS);
  });

  it('considers the domain unlocked only before the deadline', () => {
    expect(isDomainOverLimit(60, 1, 200_000, 199_999)).toBe(false);
    expect(isDomainOverLimit(60, 1, 200_000, 200_000)).toBe(true);
  });

  it('requires usage to reach the configured limit', () => {
    expect(isDomainOverLimit(59, 1, null, 100_000)).toBe(false);
    expect(isDomainOverLimit(60, 1, null, 100_000)).toBe(true);
  });
});
