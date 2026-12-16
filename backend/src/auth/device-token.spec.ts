import { describe, expect, it } from 'vitest';

import { createDeviceToken, hashDeviceToken } from './device-token';

describe('device token utilities', () => {
  it('creates a 32-byte random token and stores only a SHA-256 digest', () => {
    const token = createDeviceToken();

    expect(token).toMatch(/^[a-f\d]{64}$/u);
    expect(hashDeviceToken(token)).toMatch(/^[a-f\d]{64}$/u);
    expect(hashDeviceToken(token)).not.toBe(token);
    expect(hashDeviceToken(token)).toBe(hashDeviceToken(token));
  });
});
