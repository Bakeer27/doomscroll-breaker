import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_SETTINGS,
  readSettings,
  TRACKING_SETTINGS_KEY,
  validateSettings,
  writeSettings,
  type Settings,
} from './settings';

const storedValues: Record<string, unknown> = {};
const localStorage = {
  get: vi.fn(async (key: string) =>
    Object.hasOwn(storedValues, key) ? { [key]: storedValues[key] } : {},
  ),
  set: vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(storedValues, items);
  }),
};

beforeEach(() => {
  for (const key of Object.keys(storedValues)) {
    delete storedValues[key];
  }
  localStorage.get.mockClear();
  localStorage.set.mockClear();
  vi.stubGlobal('chrome', { storage: { local: localStorage } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('settings storage', () => {
  it('writes defaults to local storage only when no settings exist', async () => {
    const settings = await readSettings();

    expect(settings).toEqual(DEFAULT_SETTINGS);
    expect(localStorage.set).toHaveBeenCalledWith({
      [TRACKING_SETTINGS_KEY]: DEFAULT_SETTINGS,
    });

    await readSettings();
    expect(localStorage.set).toHaveBeenCalledTimes(1);
  });

  it('writes validated settings and returns their normalized values', async () => {
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      sites: [
        {
          domain: 'https://www.youtube.com/shorts',
          dailyLimitMinutes: 1,
        },
      ],
      blockDurationMinutes: 15,
      continueMode: 'hard',
    };

    const saved = await writeSettings(settings);

    expect(saved.sites[0]?.domain).toBe('youtube.com');
    expect(saved.sites[0]?.dailyLimitMinutes).toBe(1);
    expect(storedValues[TRACKING_SETTINGS_KEY]).toEqual(saved);
  });

  it('migrates existing unversioned Phase 2 settings without resetting sites', async () => {
    storedValues[TRACKING_SETTINGS_KEY] = {
      sites: [{ domain: 'reddit.com', dailyLimitMinutes: 25 }],
    };

    const settings = await readSettings();

    expect(settings).toEqual({
      schemaVersion: DEFAULT_SETTINGS.schemaVersion,
      sites: [{ domain: 'reddit.com', dailyLimitMinutes: 25 }],
      blockDurationMinutes: 10,
      continueMode: 'sentence',
    });
    expect(storedValues[TRACKING_SETTINGS_KEY]).toEqual(settings);
  });
});

describe('settings validation', () => {
  it('rejects duplicate domains after normalization', () => {
    expect(() =>
      validateSettings({
        ...DEFAULT_SETTINGS,
        sites: [
          { domain: 'youtube.com', dailyLimitMinutes: 30 },
          {
            domain: 'https://www.youtube.com/watch',
            dailyLimitMinutes: 60,
          },
        ],
      }),
    ).toThrow('already being tracked');
  });

  it('rejects daily limits outside the supported range', () => {
    expect(() =>
      validateSettings({
        ...DEFAULT_SETTINGS,
        sites: [{ domain: 'youtube.com', dailyLimitMinutes: 1441 }],
      }),
    ).toThrow('1–1440 minutes');
  });
});
