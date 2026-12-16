import { describe, expect, it } from 'vitest';

import {
  calculateBackoffDelay,
  classifySyncResponse,
  cleanSuccessfulDays,
  createSyncLock,
  extractConflictSettings,
  getSyncFailureAction,
  parseRetryAfter,
  splitUsageBatches,
  shouldAskForSettingsConflict,
  validateBackendUrl,
  validateServerSettings,
} from './logic';
import { EMPTY_SYNC_STATE, SYNC_SCHEMA_VERSION, toSyncStatus } from './state';

describe('backend URL validation', () => {
  it('allows local HTTP and normalizes trailing slashes', () => {
    expect(validateBackendUrl('http://localhost:3000///')).toBe(
      'http://localhost:3000',
    );
    expect(validateBackendUrl('http://127.0.0.1:3000')).toBe(
      'http://127.0.0.1:3000',
    );
  });

  it.each([
    'http://example.com',
    'https://example.com/path',
    'https://user:pass@example.com',
    'https://example.com?token=secret',
  ])('rejects unsafe URL %s', (url) => {
    expect(() => validateBackendUrl(url)).toThrow();
  });
});

describe('usage batching and dirty days', () => {
  it('splits requests at 500 and cleans only successfully attempted versions', () => {
    const entries = Array.from({ length: 1001 }, (_, index) => ({
      date: '2026-12-01',
      domain: `site${index}.example`,
      seconds: index,
    }));
    expect(splitUsageBatches(entries).map((batch) => batch.length)).toEqual([
      500, 500, 1,
    ]);

    expect(
      cleanSuccessfulDays(
        { '2026-11-30': 1, '2026-12-01': 2 },
        { '2026-11-30': 1, '2026-12-01': 1 },
        ['2026-11-30', '2026-12-01'],
      ),
    ).toEqual({ '2026-12-01': 2 });
    expect(
      cleanSuccessfulDays({ '2026-11-30': 1 }, { '2026-11-30': 1 }, []),
    ).toEqual({ '2026-11-30': 1 });
  });
});

describe('sync response handling and retry', () => {
  it.each([
    [401, 'unauthorized'],
    [429, 'rate-limited'],
    [400, 'bad-request'],
    [503, 'server-error'],
  ] as const)('classifies HTTP %d', (status, kind) => {
    expect(classifySyncResponse(status)).toBe(kind);
  });

  it('uses exponential jitter with an hour cap and honors Retry-After', () => {
    expect(calculateBackoffDelay(1, 0)).toBe(500);
    expect(calculateBackoffDelay(2, 1)).toBe(3000);
    expect(calculateBackoffDelay(20, 1)).toBe(60 * 60 * 1000);
    expect(parseRetryAfter('12')).toBe(12_000);
    expect(calculateBackoffDelay(2, 0.5, 90_000)).toBe(90_000);
  });

  it('stops on 401, honors 429, pauses on 400, and retries 5xx', () => {
    expect(getSyncFailureAction(401, 2, null)).toMatchObject({
      retry: false,
      requiresReconnect: true,
    });
    expect(getSyncFailureAction(429, 2, '30', 0.5).retryDelayMs).toBe(30_000);
    expect(getSyncFailureAction(400, 2, null)).toMatchObject({
      retry: false,
      pauseAutomaticRetries: true,
    });
    expect(getSyncFailureAction(503, 2, null, 0.5)).toMatchObject({
      errorCode: 'server',
      retry: true,
      retryDelayMs: 2000,
    });
  });
});

describe('remote settings validation', () => {
  it('validates the whole payload before returning applicable settings', () => {
    const response = {
      schemaVersion: 1,
      payload: {
        sites: [
          { domain: 'https://www.youtube.com/watch', dailyLimitMinutes: 45 },
        ],
        blockDurationMinutes: 10,
        continueMode: 'sentence',
        blockedUntil: { 'youtube.com': 123 },
        token: 'secret-token-from-an-untrusted-response',
      },
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const validated = validateServerSettings(response);
    expect(validated?.settings.sites[0]?.domain).toBe('youtube.com');
    expect(JSON.stringify(validated)).not.toContain(
      'secret-token-from-an-untrusted-response',
    );

    expect(() =>
      validateServerSettings({
        ...response,
        payload: {
          ...response.payload,
          sites: [
            { domain: 'youtube.com', dailyLimitMinutes: 60 },
            { domain: 'reddit.com', dailyLimitMinutes: 0 },
          ],
        },
      }),
    ).toThrow();
  });

  it('asks before applying existing server settings on first connection or remote change', () => {
    expect(
      shouldAskForSettingsConflict(true, true, null, '2026-12-01T00:00:00Z'),
    ).toBe(true);
    expect(
      shouldAskForSettingsConflict(
        true,
        true,
        '2026-12-01T00:00:00Z',
        '2026-12-01T00:00:00Z',
      ),
    ).toBe(false);
    expect(shouldAskForSettingsConflict(true, false, null, '')).toBe(false);
  });

  it('reads conflict settings from the backend error envelope', () => {
    const current = {
      schemaVersion: 1,
      payload: {
        sites: [{ domain: 'reddit.com', dailyLimitMinutes: 30 }],
        blockDurationMinutes: 10,
        continueMode: 'hard',
      },
      updatedAt: '2026-12-01T00:00:00Z',
    };
    expect(
      extractConflictSettings({
        statusCode: 409,
        error: { code: 'SETTINGS_CONFLICT', current },
      })?.settings.sites[0]?.dailyLimitMinutes,
    ).toBe(30);
  });
});

describe('sync lock', () => {
  it('refuses overlapping work and releases after completion', async () => {
    const lock = createSyncLock();
    let release!: () => void;
    const first = lock.run(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve('complete');
        }),
    );
    await Promise.resolve();

    expect(await lock.run(async () => 'overlap')).toEqual({
      acquired: false,
    });
    release();
    expect(await first).toEqual({ acquired: true, value: 'complete' });
    expect(await lock.run(async () => 'again')).toEqual({
      acquired: true,
      value: 'again',
    });
  });

  describe('sync status privacy', () => {
    it('does not serialize a device token into the public status object', () => {
      const status = toSyncStatus(
        {
          ...EMPTY_SYNC_STATE,
          settingsConflict: {
            schemaVersion: 1,
            payload: {
              sites: [{ domain: 'youtube.com', dailyLimitMinutes: 45 }],
              blockDurationMinutes: 10,
              continueMode: 'sentence',
              token: 'secret-token',
            },
            updatedAt: '2026-12-01T00:00:00Z',
          },
        },
        {
          schemaVersion: SYNC_SCHEMA_VERSION,
          days: {},
        },
      );
      expect(JSON.stringify(status)).not.toContain('secret-token');
      expect(status).not.toHaveProperty('token');
    });
  });
});
