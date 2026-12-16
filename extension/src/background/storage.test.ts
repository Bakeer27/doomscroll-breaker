import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getDailyUsage,
  getTrackingCheckpoint,
  saveDailyUsage,
  saveTrackingCheckpoint,
} from './storage';

describe('daily usage storage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('writes whole integer seconds when given a fractional increment', async () => {
    const get = vi.fn().mockImplementation(async (key: string) => {
      if (key === 'dailyUsage') {
        return {};
      }
      return {};
    });
    const set = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', { storage: { local: { get, set } } });

    await saveDailyUsage({
      '2026-11-30': { 'youtube.com': 85.047 },
    });

    expect(set).toHaveBeenCalledWith({
      dailyUsage: { '2026-11-30': { 'youtube.com': 85 } },
    });
    expect(set).toHaveBeenCalledWith({
      dirtyUsageDays: {
        schemaVersion: 1,
        days: { '2026-11-30': 1 },
      },
    });
  });

  it('normalizes fractional values already stored in local usage', async () => {
    const set = vi.fn().mockResolvedValue(undefined);
    const get = vi.fn().mockResolvedValue({
      dailyUsage: { '2026-11-30': { 'youtube.com': 85.047 } },
    });
    vi.stubGlobal('chrome', { storage: { local: { get, set } } });

    await expect(getDailyUsage()).resolves.toEqual({
      '2026-11-30': { 'youtube.com': 85 },
    });
    expect(set).toHaveBeenCalledWith({
      dailyUsage: { '2026-11-30': { 'youtube.com': 85 } },
    });
  });

  it('persists and parses tracking checkpoints with and without remainderMs', async () => {
    const sessionData: Record<string, unknown> = {};
    const get = vi.fn(async (key: string) =>
      key in sessionData ? { [key]: sessionData[key] } : {},
    );
    const set = vi.fn(async (values: Record<string, unknown>) => {
      Object.assign(sessionData, values);
    });
    vi.stubGlobal('chrome', { storage: { session: { get, set } } });

    sessionData.trackingSession = {
      lastEvaluatedAt: 1000,
      activeDomain: 'youtube.com',
    };
    await expect(getTrackingCheckpoint()).resolves.toEqual({
      lastEvaluatedAt: 1000,
      activeDomain: 'youtube.com',
      remainderMs: 0,
    });

    await saveTrackingCheckpoint({
      lastEvaluatedAt: 2500,
      activeDomain: 'youtube.com',
      remainderMs: 450,
    });
    await expect(getTrackingCheckpoint()).resolves.toEqual({
      lastEvaluatedAt: 2500,
      activeDomain: 'youtube.com',
      remainderMs: 450,
    });

    sessionData.trackingSession = {
      lastEvaluatedAt: 3000,
      activeDomain: 'youtube.com',
      remainderMs: 1200,
    };
    await expect(getTrackingCheckpoint()).rejects.toThrow(
      'Stored tracking checkpoint has an invalid format.',
    );
  });
});
