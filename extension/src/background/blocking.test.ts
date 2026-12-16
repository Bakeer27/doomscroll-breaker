import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBlockRule } from '../blocking/logic';
import { BLOCKED_UNTIL_KEY } from '../blocking/state';
import { getLocalDateKey, getNextLocalMidnight } from '../tracking/time';
import type { Settings } from '../settings/settings';
import { reconcileBlocks, requestDomainBlock } from './blocking';

const blockedPageUrl = 'chrome-extension://test-id/blocked.html';
const domain = 'example.com';

function createChromeMock(
  localData: Record<string, unknown>,
  rules: chrome.declarativeNetRequest.Rule[] = [],
  alarms: chrome.alarms.Alarm[] = [],
) {
  const activeRules = [...rules];
  const activeAlarms = [...alarms];
  const get = vi.fn(async (key: string) =>
    key in localData ? { [key]: localData[key] } : {},
  );
  const set = vi.fn(async (values: Record<string, unknown>) => {
    Object.assign(localData, values);
  });
  const updateDynamicRules = vi.fn(
    async (options: {
      addRules?: chrome.declarativeNetRequest.Rule[];
      removeRuleIds?: number[];
    }) => {
      const removeRuleIds = new Set(options.removeRuleIds ?? []);
      for (let index = activeRules.length - 1; index >= 0; index -= 1) {
        if (removeRuleIds.has(activeRules[index]!.id)) {
          activeRules.splice(index, 1);
        }
      }
      activeRules.push(...(options.addRules ?? []));
    },
  );
  const clearAlarm = vi.fn(async (name: string) => {
    const index = activeAlarms.findIndex((alarm) => alarm.name === name);
    if (index >= 0) {
      activeAlarms.splice(index, 1);
    }
    return index >= 0;
  });

  return {
    api: {
      storage: { local: { get, set } },
      permissions: { contains: vi.fn(async () => true) },
      alarms: {
        create: vi.fn(),
        getAll: vi.fn(async () => activeAlarms),
        clear: clearAlarm,
      },
      declarativeNetRequest: {
        getDynamicRules: vi.fn(async () => activeRules),
        updateDynamicRules,
      },
      runtime: { getURL: vi.fn(() => blockedPageUrl) },
      tabs: { query: vi.fn(async () => []) },
    },
    activeRules,
    clearAlarm,
    get,
    set,
    updateDynamicRules,
  };
}

const hardBlockSettings: Settings = {
  schemaVersion: 1,
  sites: [{ domain, dailyLimitMinutes: 1 }],
  blockDurationMinutes: 10,
  continueMode: 'hard',
};

describe('hard block reconciliation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('blocks an over-limit domain until the next local midnight', async () => {
    const now = new Date(2026, 11, 1, 12).getTime();
    const today = getLocalDateKey(now);
    const deadline = getNextLocalMidnight(now);
    const localData: Record<string, unknown> = {
      dailyUsage: { [today]: { [domain]: 60 } },
    };
    const chromeMock = createChromeMock(localData);
    vi.stubGlobal('chrome', chromeMock.api);

    await reconcileBlocks(hardBlockSettings, now);

    expect(localData[BLOCKED_UNTIL_KEY]).toEqual({
      schemaVersion: 2,
      blockedUntil: { [domain]: deadline },
    });
    expect(chromeMock.updateDynamicRules).toHaveBeenCalledWith({
      addRules: [createBlockRule(domain, 1_000_000, blockedPageUrl)],
    });
    expect(chromeMock.api.alarms.create).toHaveBeenCalledWith(
      `block-expiry:${domain}`,
      { when: deadline },
    );
  });

  it('restores a persisted block rule and midnight alarm after worker restart', async () => {
    const now = new Date(2026, 11, 1, 12).getTime();
    const today = getLocalDateKey(now);
    const deadline = getNextLocalMidnight(now);
    const localData: Record<string, unknown> = {
      [BLOCKED_UNTIL_KEY]: {
        schemaVersion: 1,
        blockedUntil: { [domain]: deadline },
        hardBlockDates: { [domain]: today },
      },
      dailyUsage: { [today]: { [domain]: 60 } },
    };
    const chromeMock = createChromeMock(localData);
    vi.stubGlobal('chrome', chromeMock.api);

    await reconcileBlocks(hardBlockSettings, now);

    expect(localData[BLOCKED_UNTIL_KEY]).toEqual({
      schemaVersion: 2,
      blockedUntil: { [domain]: deadline },
    });
    expect(chromeMock.updateDynamicRules).toHaveBeenCalledWith({
      addRules: [createBlockRule(domain, 1_000_000, blockedPageUrl)],
    });
    expect(chromeMock.api.alarms.create).toHaveBeenCalledWith(
      `block-expiry:${domain}`,
      { when: deadline },
    );
  });

  it('clears the expired block, dynamic rule, and alarm at local midnight', async () => {
    const previousDay = new Date(2026, 11, 1, 12).getTime();
    const deadline = getNextLocalMidnight(previousDay);
    const previousDate = getLocalDateKey(previousDay);
    const rule = createBlockRule(domain, 1_000_000, blockedPageUrl);
    const localData: Record<string, unknown> = {
      [BLOCKED_UNTIL_KEY]: {
        schemaVersion: 2,
        blockedUntil: { [domain]: deadline },
      },
      dailyUsage: { [previousDate]: { [domain]: 60 } },
    };
    const chromeMock = createChromeMock(
      localData,
      [rule],
      [
        {
          name: `block-expiry:${domain}`,
          scheduledTime: deadline,
        } as chrome.alarms.Alarm,
      ],
    );
    vi.stubGlobal('chrome', chromeMock.api);

    await reconcileBlocks(hardBlockSettings, deadline);

    expect(getLocalDateKey(deadline)).not.toBe(previousDate);
    expect(localData.dailyUsage).toEqual({ [previousDate]: { [domain]: 60 } });
    expect(localData[BLOCKED_UNTIL_KEY]).toEqual({
      schemaVersion: 2,
      blockedUntil: {},
    });
    expect(chromeMock.updateDynamicRules).toHaveBeenCalledWith({
      removeRuleIds: [1_000_000],
    });
    expect(chromeMock.clearAlarm).toHaveBeenCalledWith(
      `block-expiry:${domain}`,
    );
  });

  it('preserves an existing longer block past local midnight in hard-block mode', async () => {
    const now = new Date(2026, 11, 1, 12).getTime();
    const today = getLocalDateKey(now);
    const midnight = getNextLocalMidnight(now);
    const longerDeadline = midnight + 60 * 60_000;
    const localData: Record<string, unknown> = {
      [BLOCKED_UNTIL_KEY]: {
        schemaVersion: 2,
        blockedUntil: { [domain]: longerDeadline },
      },
      dailyUsage: { [today]: { [domain]: 60 } },
    };
    const chromeMock = createChromeMock(localData);
    vi.stubGlobal('chrome', chromeMock.api);

    await reconcileBlocks(hardBlockSettings, now);

    expect(localData[BLOCKED_UNTIL_KEY]).toEqual({
      schemaVersion: 2,
      blockedUntil: { [domain]: longerDeadline },
    });
  });

  it('supports blocking an explicit tracked domain from an extension page', async () => {
    const now = new Date(2026, 11, 1, 12).getTime();
    const localData: Record<string, unknown> = {
      trackingSettings: hardBlockSettings,
    };
    const chromeMock = createChromeMock(localData);
    vi.stubGlobal('chrome', chromeMock.api);

    const reply = await requestDomainBlock(
      { id: 'ext-id', url: 'chrome-extension://ext-id/index.html' },
      now,
      domain,
    );

    expect(reply).toEqual({
      ok: true,
      blockedUntil: now + 10 * 60_000,
    });
    expect(localData[BLOCKED_UNTIL_KEY]).toEqual({
      schemaVersion: 2,
      blockedUntil: { [domain]: now + 10 * 60_000 },
    });
  });
});
