import { getLocalDateKey } from '../tracking/time';
import { getDailyUsage } from '../background/storage';
import {
  readSettings,
  writeSettings,
  type Settings,
} from '../settings/settings';
import {
  calculateBackoffDelay,
  cleanSuccessfulDays,
  createSyncLock,
  extractConflictSettings,
  getSyncFailureAction,
  splitUsageBatches,
  shouldAskForSettingsConflict,
  validateBackendUrl,
  validateServerSettings,
  type ServerSettings,
  type UsageEntry,
} from './logic';
import {
  clearSyncConnectionAndState,
  acquirePersistentSyncLock,
  EMPTY_SYNC_STATE,
  markUsageDaysDirty,
  readConnection,
  readDirtyUsageDays,
  readSyncState,
  releasePersistentSyncLock,
  writeConnection,
  writeDirtyUsageDays,
  writeSyncState,
  type SettingsConflict,
  type SyncConnection,
  type SyncErrorCode,
  type SyncState,
} from './state';

export const SYNC_PERIODIC_ALARM = 'backend-sync-periodic';
export const SYNC_RETRY_ALARM = 'backend-sync-retry';
export const SYNC_SETTINGS_DEBOUNCE_ALARM = 'backend-sync-settings-debounce';
const SYNC_INTERVAL_MINUTES = 15;
const MAX_USAGE_LOOKBACK_DAYS = 30;
const SETTINGS_SYNC_SCHEMA_VERSION = 1;
const syncLock = createSyncLock();
let activeSyncPromise: Promise<void> | null = null;
let disconnecting = false;

interface ApiResponse {
  response: Response;
  body: unknown;
}

class HttpResponseError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter: string | null,
    readonly conflictSettings: ServerSettings | null,
  ) {
    super('Backend request failed.');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safelyExtractConflictSettings(body: unknown): ServerSettings | null {
  try {
    return extractConflictSettings(body);
  } catch {
    return null;
  }
}

function sameSettings(left: Settings | null, right: Settings): boolean {
  return left !== null && JSON.stringify(left) === JSON.stringify(right);
}

function makeErrorState(
  state: SyncState,
  errorCode: SyncErrorCode,
  changes: Partial<SyncState> = {},
): SyncState {
  return {
    ...state,
    ...changes,
    schemaVersion: 1,
    errorCode,
  };
}

async function request(
  connection: SyncConnection,
  path: string,
  init: RequestInit = {},
): Promise<ApiResponse> {
  const response = await fetch(`${connection.backendUrl}/api/v1${path}`, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      Authorization: `Bearer ${connection.token}`,
      ...init.headers,
    },
  });
  if (!response.ok) {
    const body: unknown =
      response.status === 409 ? await response.json().catch(() => null) : null;
    throw new HttpResponseError(
      response.status,
      response.headers.get('Retry-After'),
      response.status === 409 ? safelyExtractConflictSettings(body) : null,
    );
  }
  const body: unknown = await response.json().catch(() => null);
  return { response, body };
}

function localDateCutoff(now: number): string {
  const date = new Date(now);
  date.setDate(date.getDate() - (MAX_USAGE_LOOKBACK_DAYS - 1));
  return getLocalDateKey(date.getTime());
}

function isValidLocalDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(year, month - 1, day);
  return (
    parsed.getFullYear() === year &&
    parsed.getMonth() === month - 1 &&
    parsed.getDate() === day
  );
}

function toSettingsPayload(settings: Settings): Record<string, unknown> {
  return {
    sites: settings.sites.map(({ domain, dailyLimitMinutes }) => ({
      domain,
      dailyLimitMinutes,
    })),
    blockDurationMinutes: settings.blockDurationMinutes,
    continueMode: settings.continueMode,
  };
}

async function saveSettingsBaseline(
  state: SyncState,
  settings: Settings,
  updatedAt: string | null,
): Promise<void> {
  await writeSyncState({
    ...state,
    serverSettingsUpdatedAt: updatedAt,
    lastSyncedSettings: settings,
    settingsConflict: null,
    settingsConflictDismissed: false,
  });
}

async function storeSettingsConflict(
  serverSettings: ServerSettings,
): Promise<void> {
  const state = await readSyncState();
  const conflict: SettingsConflict = {
    schemaVersion: SETTINGS_SYNC_SCHEMA_VERSION,
    payload: toSettingsPayload(serverSettings.settings),
    updatedAt: serverSettings.updatedAt,
  };
  await writeSyncState(
    makeErrorState(state, 'settings-conflict', {
      settingsConflict: conflict,
      settingsConflictDismissed: false,
    }),
  );
}

async function markAllRecentUsageDirty(now: number): Promise<void> {
  const usage = await getDailyUsage();
  const cutoff = localDateCutoff(now);
  const dates = Object.keys(usage).filter(
    (date) =>
      isValidLocalDateKey(date) &&
      date >= cutoff &&
      date <= getLocalDateKey(now),
  );
  await markUsageDaysDirty(dates);
}

async function sendUsage(
  connection: SyncConnection,
  now: number,
): Promise<void> {
  const [usage, dirtyRecord] = await Promise.all([
    getDailyUsage(),
    readDirtyUsageDays(),
  ]);
  const today = getLocalDateKey(now);
  const cutoff = localDateCutoff(now);
  const dirtyDays = Object.fromEntries(
    Object.entries(dirtyRecord.days).filter(
      ([date]) => isValidLocalDateKey(date) && date >= cutoff && date <= today,
    ),
  );
  if (Object.keys(dirtyDays).length !== Object.keys(dirtyRecord.days).length) {
    await writeDirtyUsageDays(dirtyDays);
  }

  const dates = Array.from(new Set([...Object.keys(dirtyDays), today])).sort();
  const attemptedVersions = { ...dirtyDays };
  const entries: UsageEntry[] = dates.flatMap((date) =>
    Object.entries(usage[date] ?? {}).map(([domain, seconds]) => ({
      date,
      domain,
      seconds: Math.floor(seconds),
    })),
  );

  const remainingEntriesByDate: Record<string, number> = {};
  for (const entry of entries) {
    remainingEntriesByDate[entry.date] =
      (remainingEntriesByDate[entry.date] ?? 0) + 1;
  }
  const completedDates = new Set<string>();

  // Keep each day dirty until every one of its batches has been acknowledged.
  for (const batch of splitUsageBatches(entries)) {
    if (batch.length === 0) {
      continue;
    }
    await request(connection, '/usage/sync', {
      method: 'POST',
      body: JSON.stringify({ entries: batch }),
    });

    for (const entry of batch) {
      remainingEntriesByDate[entry.date] -= 1;
      if (remainingEntriesByDate[entry.date] === 0) {
        completedDates.add(entry.date);
      }
    }
    const latestDirty = await readDirtyUsageDays();
    await writeDirtyUsageDays(
      cleanSuccessfulDays(
        latestDirty.days,
        attemptedVersions,
        Array.from(completedDates),
      ),
    );
  }
}

async function putSettings(
  connection: SyncConnection,
  settings: Settings,
  baseUpdatedAt: string | null,
): Promise<ServerSettings> {
  try {
    const { body } = await request(connection, '/settings', {
      method: 'PUT',
      body: JSON.stringify({
        schemaVersion: SETTINGS_SYNC_SCHEMA_VERSION,
        payload: toSettingsPayload(settings),
        ...(baseUpdatedAt ? { baseUpdatedAt } : {}),
      }),
    });
    const saved = validateServerSettings(body);
    if (!saved) {
      throw new Error('The server did not confirm the settings update.');
    }
    return saved;
  } catch (error) {
    if (error instanceof HttpResponseError && error.status === 409) {
      const currentSettings = error.conflictSettings;
      if (currentSettings) {
        await storeSettingsConflict(currentSettings);
      } else {
        const state = await readSyncState();
        await writeSyncState(makeErrorState(state, 'settings-invalid'));
      }
    }
    throw error;
  }
}

async function synchronizeSettings(connection: SyncConnection): Promise<void> {
  const localSettings = await readSettings();
  const state = await readSyncState();

  if (state.settingsConflict) {
    return;
  }

  const { body } = await request(connection, '/settings');
  let serverSettings: ServerSettings | null;
  try {
    serverSettings = validateServerSettings(body);
  } catch {
    const latestState = await readSyncState();
    await writeSyncState(makeErrorState(latestState, 'settings-invalid'));
    return;
  }

  if (!serverSettings) {
    const saved = await putSettings(connection, localSettings, null);
    await saveSettingsBaseline(
      await readSyncState(),
      localSettings,
      saved.updatedAt,
    );
    return;
  }

  if (
    shouldAskForSettingsConflict(
      true,
      true,
      state.serverSettingsUpdatedAt,
      serverSettings.updatedAt,
    )
  ) {
    await storeSettingsConflict(serverSettings);
    return;
  }

  if (!sameSettings(state.lastSyncedSettings, localSettings)) {
    const saved = await putSettings(
      connection,
      localSettings,
      serverSettings.updatedAt,
    );
    await saveSettingsBaseline(
      await readSyncState(),
      localSettings,
      saved.updatedAt,
    );
    return;
  }

  await saveSettingsBaseline(
    await readSyncState(),
    serverSettings.settings,
    serverSettings.updatedAt,
  );
}

function getFailureDetails(
  error: unknown,
  failureCount: number,
): {
  code: SyncErrorCode;
  retryDelayMs?: number;
  retry: boolean;
  requiresReconnect: boolean;
  pauseAutomaticRetries: boolean;
} {
  if (!(error instanceof HttpResponseError)) {
    return {
      code: 'network',
      retry: true,
      requiresReconnect: false,
      pauseAutomaticRetries: false,
      retryDelayMs: calculateBackoffDelay(failureCount, Math.random()),
    };
  }

  const action = getSyncFailureAction(
    error.status,
    failureCount,
    error.retryAfter,
  );
  return {
    code: action.errorCode,
    retry: action.retry,
    retryDelayMs: action.retryDelayMs,
    requiresReconnect: action.requiresReconnect,
    pauseAutomaticRetries: action.pauseAutomaticRetries,
  };
}

async function updateFailureState(error: unknown): Promise<void> {
  const state = await readSyncState();
  const failureCount = state.failureCount + 1;
  const details = getFailureDetails(error, failureCount);

  if (details.requiresReconnect) {
    await writeSyncState(
      makeErrorState(state, details.code, {
        status: 'reconnect-required',
        failureCount,
        nextScheduledAttemptAt: null,
      }),
    );
    await chrome.alarms.clear(SYNC_RETRY_ALARM);
    return;
  }

  if (details.pauseAutomaticRetries || !details.retry) {
    await writeSyncState(
      makeErrorState(state, details.code, {
        failureCount,
        nextScheduledAttemptAt: null,
        pausedAfterBadRequest: details.pauseAutomaticRetries,
      }),
    );
    await chrome.alarms.clear(SYNC_RETRY_ALARM);
    return;
  }

  const delay =
    details.retryDelayMs ?? calculateBackoffDelay(failureCount, Math.random());
  const nextAttemptAt = Date.now() + delay;
  await writeSyncState(
    makeErrorState(state, details.code, {
      failureCount,
      nextScheduledAttemptAt: nextAttemptAt,
      pausedAfterBadRequest: false,
    }),
  );
  chrome.alarms.create(SYNC_RETRY_ALARM, { when: nextAttemptAt });
}

async function canReachBackend(connection: SyncConnection): Promise<boolean> {
  const hasPermission = await chrome.permissions.contains({
    origins: [`${connection.backendUrl}/*`],
  });
  if (hasPermission) {
    return true;
  }

  const state = await readSyncState();
  await writeSyncState(
    makeErrorState(state, 'permission', {
      nextScheduledAttemptAt: null,
    }),
  );
  return false;
}

async function getNextPeriodicSyncTime(): Promise<number | null> {
  const alarm = await chrome.alarms.get(SYNC_PERIODIC_ALARM);
  return alarm ? alarm.scheduledTime : null;
}

async function performSync(force: boolean): Promise<void> {
  const connection = await readConnection();
  if (!connection) {
    return;
  }

  const state = await readSyncState();
  if (state.status === 'reconnect-required') {
    return;
  }
  if (!force && state.pausedAfterBadRequest) {
    return;
  }
  if (
    !force &&
    state.nextScheduledAttemptAt !== null &&
    state.nextScheduledAttemptAt > Date.now()
  ) {
    return;
  }
  if (!(await canReachBackend(connection))) {
    return;
  }

  await writeSyncState({
    ...state,
    status: 'connected',
    errorCode: state.settingsConflict ? 'settings-conflict' : 'none',
    nextScheduledAttemptAt: null,
    pausedAfterBadRequest: false,
  });
  await chrome.alarms.clear(SYNC_RETRY_ALARM);

  try {
    await sendUsage(connection, Date.now());
    await synchronizeSettings(connection);
    const latestState = await readSyncState();
    const errorCode =
      latestState.errorCode === 'settings-conflict' ||
      latestState.errorCode === 'settings-invalid'
        ? latestState.errorCode
        : 'none';
    await writeSyncState({
      ...latestState,
      status: 'connected',
      lastSuccessfulSyncAt: Date.now(),
      failureCount: 0,
      nextScheduledAttemptAt: await getNextPeriodicSyncTime(),
      errorCode,
    });
  } catch (error) {
    if (error instanceof HttpResponseError && error.status === 409) {
      const latestState = await readSyncState();
      await writeSyncState({
        ...latestState,
        status: 'connected',
        lastSuccessfulSyncAt: Date.now(),
        failureCount: 0,
        nextScheduledAttemptAt: await getNextPeriodicSyncTime(),
      });
      return;
    }
    if (error instanceof HttpResponseError && error.status === 400) {
      console.warn(
        'Backend rejected a sync request (400). Automatic retries are paused until the next manual sync.',
      );
    }
    await updateFailureState(error);
  }
}

export async function runSync(force = false): Promise<void> {
  if (disconnecting) {
    return;
  }
  if (activeSyncPromise) {
    const state = await readSyncState();
    const nextAttemptAt = Date.now() + 5000;
    await writeSyncState({
      ...state,
      nextScheduledAttemptAt: nextAttemptAt,
    });
    chrome.alarms.create(SYNC_RETRY_ALARM, { when: nextAttemptAt });
    return;
  }

  const task = syncLock.run(async () => {
    const ownerId = crypto.randomUUID();
    // The local lease lets a restarted worker recover a lock left by interrupted work.
    const lockClaim = await acquirePersistentSyncLock(ownerId);
    if (!lockClaim.acquired) {
      const state = await readSyncState();
      const nextAttemptAt = Math.max(
        Date.now() + 1000,
        lockClaim.expiresAt + 100,
      );
      await writeSyncState({
        ...state,
        nextScheduledAttemptAt: nextAttemptAt,
      });
      chrome.alarms.create(SYNC_RETRY_ALARM, { when: nextAttemptAt });
      return;
    }

    try {
      await performSync(force);
    } finally {
      await releasePersistentSyncLock(ownerId);
    }
  });
  const run = task.then(async (result) => {
    if (!result.acquired) {
      const state = await readSyncState();
      const nextAttemptAt = Date.now() + 5000;
      await writeSyncState({
        ...state,
        nextScheduledAttemptAt: nextAttemptAt,
      });
      chrome.alarms.create(SYNC_RETRY_ALARM, { when: nextAttemptAt });
    }
  });
  activeSyncPromise = run;
  try {
    await run;
  } finally {
    if (activeSyncPromise === run) {
      activeSyncPromise = null;
    }
  }
}

export async function connectBackend(rawUrl: string): Promise<void> {
  const backendUrl = validateBackendUrl(rawUrl);
  const previousConnection = await readConnection();
  const permissionGranted = await chrome.permissions.contains({
    origins: [`${backendUrl}/*`],
  });
  if (!permissionGranted) {
    if (!previousConnection) {
      const state = await readSyncState();
      await writeSyncState(
        makeErrorState(state, 'permission', {
          status: 'disconnected',
          nextScheduledAttemptAt: null,
        }),
      );
    }
    throw new Error(
      'Backend access was not granted. Sync remains disconnected.',
    );
  }

  const recordConnectError = async (
    errorCode: SyncErrorCode,
  ): Promise<void> => {
    if (previousConnection) {
      return;
    }
    const state = await readSyncState();
    await writeSyncState(
      makeErrorState(state, errorCode, {
        status: 'disconnected',
        nextScheduledAttemptAt: null,
      }),
    );
  };

  let registration: Response;
  try {
    registration = await fetch(`${backendUrl}/api/v1/devices/register`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
  } catch {
    await recordConnectError('network');
    throw new Error('Could not reach the backend to register this device.');
  }
  if (!registration.ok) {
    await recordConnectError(
      registration.status >= 500 ? 'server' : 'bad-request',
    );
    throw new Error('Could not register this device with the backend.');
  }
  const body: unknown = await registration.json();
  if (
    !isRecord(body) ||
    typeof body.deviceId !== 'string' ||
    typeof body.token !== 'string' ||
    body.token.length === 0
  ) {
    throw new Error('The backend returned an invalid device registration.');
  }

  const connection: SyncConnection = {
    schemaVersion: 1,
    backendUrl,
    deviceId: body.deviceId,
    token: body.token,
  };
  await markAllRecentUsageDirty(Date.now());
  await writeConnection(connection);
  if (previousConnection && previousConnection.backendUrl !== backendUrl) {
    await chrome.permissions.remove({
      origins: [`${previousConnection.backendUrl}/*`],
    });
  }
  await writeSyncState({
    ...EMPTY_SYNC_STATE,
    status: 'connected',
  });
  chrome.alarms.create(SYNC_PERIODIC_ALARM, {
    periodInMinutes: SYNC_INTERVAL_MINUTES,
  });
  await runSync(true);
}

export async function disconnectBackend(): Promise<void> {
  disconnecting = true;
  if (activeSyncPromise) {
    await activeSyncPromise;
  }
  const connection = await readConnection();
  try {
    await clearSyncConnectionAndState();
    await Promise.all([
      chrome.alarms.clear(SYNC_PERIODIC_ALARM),
      chrome.alarms.clear(SYNC_RETRY_ALARM),
      chrome.alarms.clear(SYNC_SETTINGS_DEBOUNCE_ALARM),
    ]);
    if (connection) {
      await chrome.permissions.remove({
        origins: [`${connection.backendUrl}/*`],
      });
    }
  } finally {
    disconnecting = false;
  }
}

let initializationPromise: Promise<void> | null = null;

export async function reconcileBackendSyncAlarms(): Promise<boolean> {
  const connection = await readConnection();
  if (!connection) {
    await Promise.all([
      chrome.alarms.clear(SYNC_PERIODIC_ALARM),
      chrome.alarms.clear(SYNC_RETRY_ALARM),
      chrome.alarms.clear(SYNC_SETTINGS_DEBOUNCE_ALARM),
    ]);
    return false;
  }

  const periodicAlarm = await chrome.alarms.get(SYNC_PERIODIC_ALARM);
  if (!periodicAlarm) {
    chrome.alarms.create(SYNC_PERIODIC_ALARM, {
      periodInMinutes: SYNC_INTERVAL_MINUTES,
    });
  }
  const state = await readSyncState();
  if (
    state.status !== 'reconnect-required' &&
    state.nextScheduledAttemptAt !== null &&
    state.nextScheduledAttemptAt > Date.now()
  ) {
    chrome.alarms.create(SYNC_RETRY_ALARM, {
      when: state.nextScheduledAttemptAt,
    });
  } else {
    await chrome.alarms.clear(SYNC_RETRY_ALARM);
  }
  return true;
}

export function initializeBackendSync(): Promise<void> {
  if (initializationPromise) {
    return initializationPromise;
  }

  initializationPromise = (async () => {
    const connected = await reconcileBackendSyncAlarms();
    if (connected) {
      await runSync();
    }
  })();
  return initializationPromise;
}

export async function scheduleSettingsSync(): Promise<void> {
  if (!(await readConnection())) {
    return;
  }
  chrome.alarms.create(SYNC_SETTINGS_DEBOUNCE_ALARM, {
    delayInMinutes: 0.5,
  });
}

export async function resolveSettingsConflict(
  choice: 'server' | 'local' | 'cancel',
): Promise<void> {
  const state = await readSyncState();
  const conflict = state.settingsConflict;
  if (!conflict) {
    return;
  }
  if (choice === 'cancel') {
    await writeSyncState({
      ...state,
      settingsConflictDismissed: true,
    });
    return;
  }

  const connection = await readConnection();
  if (!connection) {
    throw new Error('Connect to a backend before resolving settings.');
  }

  if (choice === 'server') {
    const serverSettings = validateServerSettings({
      schemaVersion: conflict.schemaVersion,
      payload: conflict.payload,
      updatedAt: conflict.updatedAt,
    });
    if (!serverSettings) {
      throw new Error('The server settings are invalid and were not applied.');
    }
    await writeSyncState({
      ...state,
      serverSettingsUpdatedAt: serverSettings.updatedAt,
      lastSyncedSettings: serverSettings.settings,
      settingsConflict: null,
      settingsConflictDismissed: false,
      errorCode: 'none',
    });
    await writeSettings(serverSettings.settings);
    await runSync(true);
    return;
  }

  const localSettings = await readSettings();
  try {
    const saved = await putSettings(
      connection,
      localSettings,
      conflict.updatedAt,
    );
    const latestState = await readSyncState();
    await saveSettingsBaseline(latestState, localSettings, saved.updatedAt);
    await runSync(true);
  } catch (error) {
    if (error instanceof HttpResponseError && error.status === 409) {
      const latestState = await readSyncState();
      throw new Error(
        latestState.settingsConflict
          ? 'Server settings changed during the update. Review the conflict and choose again.'
          : 'The server settings were invalid. Local settings were not changed.',
        { cause: error },
      );
    }
    throw new Error('Could not save local settings to the backend.', {
      cause: error,
    });
  }
}

export async function handleBackendPermissionChange(): Promise<void> {
  const connection = await readConnection();
  if (connection) {
    await canReachBackend(connection);
  }
}
