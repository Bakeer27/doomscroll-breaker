import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const EXTENSION_ID = 'test-extension-id';
const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}/`;

interface HarnessOptions {
  hasDomainPermission?: boolean;
  initialLocalData?: Record<string, unknown>;
  activeUrl?: string;
}

function createBackgroundHarness(options: HarnessOptions = {}) {
  const localData: Record<string, unknown> = {
    trackingSettings: {
      schemaVersion: 1,
      sites: [{ domain: 'youtube.com', dailyLimitMinutes: 1 }],
      blockDurationMinutes: 10,
      continueMode: 'sentence',
    },
    ...(options.initialLocalData ?? {}),
  };
  const sessionData: Record<string, unknown> = {};
  const alarms = new Map<string, chrome.alarms.Alarm>();
  const messageListeners: Array<
    (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ) => boolean | void
  > = [];
  const alarmListeners: Array<(alarm: chrome.alarms.Alarm) => void> = [];

  const createAlarm = vi.fn(
    (name: string, alarmInfo: chrome.alarms.AlarmCreateInfo) => {
      alarms.set(name, {
        name,
        scheduledTime:
          alarmInfo.when ??
          Date.now() + (alarmInfo.periodInMinutes ?? 1) * 60_000,
        periodInMinutes: alarmInfo.periodInMinutes,
      } as chrome.alarms.Alarm);
    },
  );
  const clearAlarm = vi.fn(async (name: string) => alarms.delete(name));

  const chromeMock = {
    runtime: {
      id: EXTENSION_ID,
      getURL: vi.fn((path = '') => `${EXTENSION_ORIGIN}${path}`),
      onInstalled: { addListener: vi.fn() },
      onStartup: { addListener: vi.fn() },
      onMessage: {
        addListener: vi.fn((listener) => {
          messageListeners.push(listener);
        }),
      },
    },
    storage: {
      local: {
        get: vi.fn(async (key: string) =>
          key in localData ? { [key]: localData[key] } : {},
        ),
        set: vi.fn(async (values: Record<string, unknown>) => {
          Object.assign(localData, values);
        }),
        remove: vi.fn(async (key: string) => {
          delete localData[key];
        }),
      },
      session: {
        get: vi.fn(async (key: string) =>
          key in sessionData ? { [key]: sessionData[key] } : {},
        ),
        set: vi.fn(async (values: Record<string, unknown>) => {
          Object.assign(sessionData, values);
        }),
      },
      onChanged: { addListener: vi.fn() },
    },
    alarms: {
      create: createAlarm,
      get: vi.fn(async (name: string) => alarms.get(name)),
      getAll: vi.fn(async () => Array.from(alarms.values())),
      clear: clearAlarm,
      onAlarm: {
        addListener: vi.fn((listener) => {
          alarmListeners.push(listener);
        }),
      },
    },
    idle: {
      setDetectionInterval: vi.fn(),
      queryState: vi.fn(async () => 'active' as const),
      onStateChanged: { addListener: vi.fn() },
    },
    windows: {
      getLastFocused: vi.fn(async () => ({ id: 1, focused: true })),
      onFocusChanged: { addListener: vi.fn() },
    },
    tabs: {
      query: vi.fn(async () => [
        {
          id: 42,
          url: options.activeUrl ?? 'https://www.youtube.com/watch?v=abc',
        },
      ]),
      get: vi.fn(async () => ({
        id: 42,
        url: options.activeUrl ?? 'https://www.youtube.com/watch?v=abc',
      })),
      sendMessage: vi.fn(async () => undefined),
      update: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      onActivated: { addListener: vi.fn() },
      onUpdated: { addListener: vi.fn() },
      onRemoved: { addListener: vi.fn() },
    },
    permissions: {
      contains: vi.fn(async () => options.hasDomainPermission ?? false),
      remove: vi.fn(async () => true),
      onAdded: { addListener: vi.fn() },
      onRemoved: { addListener: vi.fn() },
    },
    scripting: {
      getRegisteredContentScripts: vi.fn(async () => []),
      registerContentScripts: vi.fn(async () => undefined),
      unregisterContentScripts: vi.fn(async () => undefined),
      executeScript: vi.fn(async () => undefined),
    },
    declarativeNetRequest: {
      getDynamicRules: vi.fn(async () => []),
      updateDynamicRules: vi.fn(async () => undefined),
    },
    action: {
      setBadgeBackgroundColor: vi.fn(async () => undefined),
      setBadgeText: vi.fn(async () => undefined),
      setTitle: vi.fn(async () => undefined),
    },
  };

  return {
    chromeMock,
    localData,
    sessionData,
    alarms,
    createAlarm,
    clearAlarm,
    messageListeners,
    alarmListeners,
  };
}

async function dispatchMessage(
  listener: (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ) => boolean | void,
  message: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<{ asyncResult: boolean | void; response: unknown }> {
  return new Promise((resolve) => {
    let settled = false;
    const asyncResult = listener(message, sender, (response) => {
      settled = true;
      queueMicrotask(() => resolve({ asyncResult, response }));
    });
    if (!asyncResult && !settled) {
      resolve({ asyncResult, response: undefined });
    }
  });
}

describe('background tracking guards and limit alarm', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('does not meter or badge domains without optional host permission', async () => {
    vi.useFakeTimers();
    const now = new Date(2026, 11, 1, 12, 0, 0).getTime();
    vi.setSystemTime(now);

    const harness = createBackgroundHarness({ hasDomainPermission: false });
    vi.stubGlobal('chrome', harness.chromeMock);

    await import('./index');

    const listener = harness.messageListeners[0]!;
    await dispatchMessage(
      listener,
      { type: 'doomscroll:reconcile-tracking' },
      { id: EXTENSION_ID, url: `${EXTENSION_ORIGIN}index.html` },
    );

    expect(harness.sessionData.trackingSession).toEqual({
      lastEvaluatedAt: now,
      activeDomain: null,
      remainderMs: 0,
    });
    expect(harness.chromeMock.action.setBadgeText).toHaveBeenCalledWith({
      text: '',
    });
    expect(harness.alarms.has('active-limit-reached')).toBe(false);
  });

  it('schedules the exact limit-reached alarm for a permitted active domain', async () => {
    vi.useFakeTimers();
    const now = new Date(2026, 11, 1, 12, 0, 0).getTime();
    vi.setSystemTime(now);

    const harness = createBackgroundHarness({
      hasDomainPermission: true,
      initialLocalData: {
        dailyUsage: { '2026-12-01': { 'youtube.com': 40 } },
      },
    });
    vi.stubGlobal('chrome', harness.chromeMock);

    await import('./index');

    const listener = harness.messageListeners[0]!;
    await dispatchMessage(
      listener,
      { type: 'doomscroll:reconcile-tracking' },
      { id: EXTENSION_ID, url: `${EXTENSION_ORIGIN}index.html` },
    );

    expect(harness.alarms.get('active-limit-reached')?.scheduledTime).toBe(
      now + 20_000,
    );
    expect(harness.chromeMock.action.setBadgeText).toHaveBeenCalledWith({
      text: '1',
    });
  });

  it('rejects privileged messages from content scripts and allows popup/options pages', async () => {
    const harness = createBackgroundHarness({ hasDomainPermission: true });
    vi.stubGlobal('chrome', harness.chromeMock);

    await import('./index');
    const listener = harness.messageListeners[0]!;

    const contentSender: chrome.runtime.MessageSender = {
      id: EXTENSION_ID,
      url: 'https://www.youtube.com/watch?v=abc',
      tab: { id: 42 } as chrome.tabs.Tab,
    };

    for (const message of [
      { type: 'sync:get-status' },
      { type: 'sync:now' },
      { type: 'doomscroll:pause-tracking' },
      { type: 'doomscroll:reconcile-tracking' },
      { type: 'doomscroll:reconcile-blocking' },
    ]) {
      const result = await dispatchMessage(listener, message, contentSender);
      expect(result.asyncResult).toBe(false);
      expect(result.response).toMatchObject({
        error: 'Unauthorized message sender.',
      });
    }

    const optionsTabSender: chrome.runtime.MessageSender = {
      id: EXTENSION_ID,
      url: `${EXTENSION_ORIGIN}options.html`,
      tab: { id: 99 } as chrome.tabs.Tab,
    };
    const syncStatusResult = await dispatchMessage(
      listener,
      { type: 'sync:get-status' },
      optionsTabSender,
    );
    expect(syncStatusResult.asyncResult).toBe(true);
    expect(syncStatusResult.response).toMatchObject({
      status: 'disconnected',
    });

    const popupSender: chrome.runtime.MessageSender = {
      id: EXTENSION_ID,
      url: `${EXTENSION_ORIGIN}index.html`,
    };
    const pauseResult = await dispatchMessage(
      listener,
      { type: 'doomscroll:pause-tracking' },
      popupSender,
    );
    expect(pauseResult.asyncResult).toBe(true);
    expect(pauseResult.response).toMatchObject({
      pausedUntil: expect.any(Number),
    });
  });
});
