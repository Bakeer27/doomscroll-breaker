import { afterEach, describe, expect, it, vi } from 'vitest';

import { markUsageDaysDirty, readDirtyUsageDays } from './state';

describe('dirty usage day persistence', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('increments a persisted version when a day changes', async () => {
    const values: Record<string, unknown> = {};
    const get = vi.fn(async (key: string) =>
      key in values ? { [key]: values[key] } : {},
    );
    const set = vi.fn(async (next: Record<string, unknown>): Promise<void> => {
      Object.assign(values, next);
    });
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', { storage: { local: { get, set, remove } } });

    await markUsageDaysDirty(['2026-12-01']);
    await markUsageDaysDirty(['2026-12-01']);

    await expect(readDirtyUsageDays()).resolves.toEqual({
      schemaVersion: 1,
      days: { '2026-12-01': 2 },
    });
  });
});
