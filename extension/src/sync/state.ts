import { validateSettings, type Settings } from '../settings/settings';
import { validateBackendUrl } from './logic';

export const SYNC_SCHEMA_VERSION = 1;
export const SYNC_CONNECTION_KEY = 'backendSyncConnection';
export const SYNC_STATE_KEY = 'backendSyncState';
export const DIRTY_USAGE_DAYS_KEY = 'dirtyUsageDays';
export const SYNC_LOCK_KEY = 'backendSyncLock';
const SYNC_LOCK_LEASE_MS = 5 * 60 * 1000;

export interface SyncConnection {
  schemaVersion: typeof SYNC_SCHEMA_VERSION;
  backendUrl: string;
  deviceId: string;
  token: string;
}

export type SyncErrorCode =
  | 'none'
  | 'permission'
  | 'network'
  | 'rate-limited'
  | 'server'
  | 'bad-request'
  | 'unauthorized'
  | 'settings-conflict'
  | 'settings-invalid';

export interface SettingsConflict {
  schemaVersion: number;
  payload: unknown;
  updatedAt: string;
}

export interface SyncState {
  schemaVersion: typeof SYNC_SCHEMA_VERSION;
  status: 'disconnected' | 'connected' | 'reconnect-required';
  lastSuccessfulSyncAt: number | null;
  nextScheduledAttemptAt: number | null;
  errorCode: SyncErrorCode;
  settingsConflict: SettingsConflict | null;
  settingsConflictDismissed: boolean;
  serverSettingsUpdatedAt: string | null;
  lastSyncedSettings: Settings | null;
  failureCount: number;
  pausedAfterBadRequest: boolean;
}

export interface DirtyUsageDays {
  schemaVersion: typeof SYNC_SCHEMA_VERSION;
  days: Record<string, number>;
}

interface PersistentSyncLock {
  schemaVersion: typeof SYNC_SCHEMA_VERSION;
  ownerId: string;
  expiresAt: number;
}

export interface SyncLockClaim {
  acquired: boolean;
  expiresAt: number;
}

export interface SyncStatus {
  status: SyncState['status'];
  lastSuccessfulSyncAt: number | null;
  nextScheduledAttemptAt: number | null;
  errorCode: SyncErrorCode;
  pendingDays: number;
  settingsConflict: SettingsConflict | null;
  settingsConflictDismissed: boolean;
}

const SYNC_ERROR_CODES: ReadonlySet<string> = new Set([
  'none',
  'permission',
  'network',
  'rate-limited',
  'server',
  'bad-request',
  'unauthorized',
  'settings-conflict',
  'settings-invalid',
]);

export const EMPTY_SYNC_STATE: SyncState = {
  schemaVersion: SYNC_SCHEMA_VERSION,
  status: 'disconnected',
  lastSuccessfulSyncAt: null,
  nextScheduledAttemptAt: null,
  errorCode: 'none',
  settingsConflict: null,
  settingsConflictDismissed: false,
  serverSettingsUpdatedAt: null,
  lastSyncedSettings: null,
  failureCount: 0,
  pausedAfterBadRequest: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSyncErrorCode(value: unknown): value is SyncErrorCode {
  return typeof value === 'string' && SYNC_ERROR_CODES.has(value);
}

function isNullableTimestamp(value: unknown): value is number | null {
  return (
    value === null || (typeof value === 'number' && Number.isFinite(value))
  );
}

export async function readConnection(): Promise<SyncConnection | null> {
  const stored = await chrome.storage.local.get(SYNC_CONNECTION_KEY);
  const value = stored[SYNC_CONNECTION_KEY];
  if (value === undefined) {
    return null;
  }
  if (
    !isRecord(value) ||
    value.schemaVersion !== SYNC_SCHEMA_VERSION ||
    typeof value.backendUrl !== 'string' ||
    typeof value.deviceId !== 'string' ||
    value.deviceId.length === 0 ||
    typeof value.token !== 'string' ||
    value.token.length === 0
  ) {
    throw new Error('Stored backend connection is invalid.');
  }
  let backendUrl: string;
  try {
    backendUrl = validateBackendUrl(value.backendUrl);
  } catch {
    throw new Error('Stored backend connection is invalid.');
  }
  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    backendUrl,
    deviceId: value.deviceId,
    token: value.token,
  };
}

export async function readBackendUrl(): Promise<string | null> {
  const stored = await chrome.storage.local.get(SYNC_CONNECTION_KEY);
  const value = stored[SYNC_CONNECTION_KEY];
  if (value === undefined) {
    return null;
  }
  if (!isRecord(value) || typeof value.backendUrl !== 'string') {
    throw new Error('Stored backend connection is invalid.');
  }
  try {
    return validateBackendUrl(value.backendUrl);
  } catch {
    throw new Error('Stored backend connection is invalid.');
  }
}

export async function writeConnection(
  connection: SyncConnection,
): Promise<void> {
  await chrome.storage.local.set({ [SYNC_CONNECTION_KEY]: connection });
}

export async function readSyncState(): Promise<SyncState> {
  const stored = await chrome.storage.local.get(SYNC_STATE_KEY);
  const value = stored[SYNC_STATE_KEY];
  if (value === undefined) {
    return { ...EMPTY_SYNC_STATE };
  }
  if (!isRecord(value) || value.schemaVersion !== SYNC_SCHEMA_VERSION) {
    throw new Error('Stored backend sync state is invalid.');
  }
  const status = value.status;
  const errorCode = value.errorCode;
  const lastSuccessfulSyncAt = value.lastSuccessfulSyncAt;
  const nextScheduledAttemptAt = value.nextScheduledAttemptAt;
  const settingsConflict = value.settingsConflict;
  const settingsConflictDismissed = value.settingsConflictDismissed;
  const serverSettingsUpdatedAt = value.serverSettingsUpdatedAt;
  const lastSyncedSettings = value.lastSyncedSettings;
  const failureCount = value.failureCount;
  const pausedAfterBadRequest = value.pausedAfterBadRequest;

  if (
    (status !== 'disconnected' &&
      status !== 'connected' &&
      status !== 'reconnect-required') ||
    !isSyncErrorCode(errorCode) ||
    !isNullableTimestamp(lastSuccessfulSyncAt) ||
    !isNullableTimestamp(nextScheduledAttemptAt) ||
    typeof settingsConflictDismissed !== 'boolean' ||
    (serverSettingsUpdatedAt !== null &&
      typeof serverSettingsUpdatedAt !== 'string') ||
    (failureCount !== undefined &&
      (typeof failureCount !== 'number' ||
        !Number.isInteger(failureCount) ||
        failureCount < 0)) ||
    (pausedAfterBadRequest !== undefined &&
      typeof pausedAfterBadRequest !== 'boolean')
  ) {
    throw new Error('Stored backend sync state is invalid.');
  }

  let parsedConflict: SettingsConflict | null;
  if (settingsConflict === null) {
    parsedConflict = null;
  } else if (
    isRecord(settingsConflict) &&
    typeof settingsConflict.schemaVersion === 'number' &&
    typeof settingsConflict.updatedAt === 'string'
  ) {
    parsedConflict = {
      schemaVersion: settingsConflict.schemaVersion,
      payload: settingsConflict.payload,
      updatedAt: settingsConflict.updatedAt,
    };
  } else {
    throw new Error('Stored backend settings conflict is invalid.');
  }

  let parsedLastSyncedSettings: Settings | null;
  if (lastSyncedSettings === null) {
    parsedLastSyncedSettings = null;
  } else {
    try {
      parsedLastSyncedSettings = validateSettings(lastSyncedSettings);
    } catch {
      throw new Error('Stored backend settings baseline is invalid.');
    }
  }

  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    status,
    lastSuccessfulSyncAt,
    nextScheduledAttemptAt,
    errorCode,
    settingsConflict: parsedConflict,
    settingsConflictDismissed,
    serverSettingsUpdatedAt,
    lastSyncedSettings: parsedLastSyncedSettings,
    failureCount: typeof failureCount === 'number' ? failureCount : 0,
    pausedAfterBadRequest:
      typeof pausedAfterBadRequest === 'boolean'
        ? pausedAfterBadRequest
        : false,
  };
}

export async function writeSyncState(state: SyncState): Promise<void> {
  await chrome.storage.local.set({ [SYNC_STATE_KEY]: state });
}

export async function readDirtyUsageDays(): Promise<DirtyUsageDays> {
  const stored = await chrome.storage.local.get(DIRTY_USAGE_DAYS_KEY);
  const value = stored[DIRTY_USAGE_DAYS_KEY];
  if (value === undefined) {
    return { schemaVersion: SYNC_SCHEMA_VERSION, days: {} };
  }
  if (
    !isRecord(value) ||
    value.schemaVersion !== SYNC_SCHEMA_VERSION ||
    !isRecord(value.days)
  ) {
    throw new Error('Stored dirty usage days are invalid.');
  }
  const days: Record<string, number> = {};
  for (const [date, version] of Object.entries(value.days)) {
    if (typeof version !== 'number' || !Number.isInteger(version)) {
      throw new Error('Stored dirty usage days are invalid.');
    }
    days[date] = version;
  }
  return { schemaVersion: SYNC_SCHEMA_VERSION, days };
}

export async function writeDirtyUsageDays(days: Record<string, number>) {
  await chrome.storage.local.set({
    [DIRTY_USAGE_DAYS_KEY]: { schemaVersion: SYNC_SCHEMA_VERSION, days },
  });
}

export async function acquirePersistentSyncLock(
  ownerId: string,
  now = Date.now(),
): Promise<SyncLockClaim> {
  const stored = await chrome.storage.local.get(SYNC_LOCK_KEY);
  const current = stored[SYNC_LOCK_KEY];
  if (
    isRecord(current) &&
    current.schemaVersion === SYNC_SCHEMA_VERSION &&
    typeof current.expiresAt === 'number' &&
    current.expiresAt > now
  ) {
    return { acquired: false, expiresAt: current.expiresAt };
  }

  const lock: PersistentSyncLock = {
    schemaVersion: SYNC_SCHEMA_VERSION,
    ownerId,
    expiresAt: now + SYNC_LOCK_LEASE_MS,
  };
  await chrome.storage.local.set({ [SYNC_LOCK_KEY]: lock });
  const confirmed = await chrome.storage.local.get(SYNC_LOCK_KEY);
  const saved = confirmed[SYNC_LOCK_KEY];
  return {
    acquired: isRecord(saved) && saved.ownerId === ownerId,
    expiresAt: lock.expiresAt,
  };
}

export async function releasePersistentSyncLock(
  ownerId: string,
): Promise<void> {
  const stored = await chrome.storage.local.get(SYNC_LOCK_KEY);
  const current = stored[SYNC_LOCK_KEY];
  if (isRecord(current) && current.ownerId === ownerId) {
    await chrome.storage.local.remove(SYNC_LOCK_KEY);
  }
}

export async function markUsageDaysDirty(
  dateKeys: readonly string[],
): Promise<void> {
  if (dateKeys.length === 0) {
    return;
  }
  const dirty = await readDirtyUsageDays();
  const days = { ...dirty.days };
  for (const date of dateKeys) {
    days[date] = (days[date] ?? 0) + 1;
  }
  await writeDirtyUsageDays(days);
}

export function toSyncStatus(
  state: SyncState,
  dirtyDays: DirtyUsageDays,
): SyncStatus {
  let settingsConflict: SettingsConflict | null = null;
  if (state.settingsConflict) {
    try {
      const validated = validateSettings({
        schemaVersion: state.settingsConflict.schemaVersion,
        ...(isRecord(state.settingsConflict.payload)
          ? {
              sites: state.settingsConflict.payload.sites,
              blockDurationMinutes:
                state.settingsConflict.payload.blockDurationMinutes,
              continueMode: state.settingsConflict.payload.continueMode,
            }
          : {}),
      });
      settingsConflict = {
        schemaVersion: state.settingsConflict.schemaVersion,
        payload: {
          sites: validated.sites.map(({ domain, dailyLimitMinutes }) => ({
            domain,
            dailyLimitMinutes,
          })),
          blockDurationMinutes: validated.blockDurationMinutes,
          continueMode: validated.continueMode,
        },
        updatedAt: state.settingsConflict.updatedAt,
      };
    } catch {
      settingsConflict = null;
    }
  }

  // Deliberately return an allow-listed, credential-free object for all UI consumers.
  return {
    status: state.status,
    lastSuccessfulSyncAt: state.lastSuccessfulSyncAt,
    nextScheduledAttemptAt: state.nextScheduledAttemptAt,
    errorCode: state.errorCode,
    pendingDays: Object.keys(dirtyDays.days).length,
    settingsConflict,
    settingsConflictDismissed: state.settingsConflictDismissed,
  };
}

export async function readSyncStatus(): Promise<SyncStatus> {
  const [state, dirtyDays] = await Promise.all([
    readSyncState(),
    readDirtyUsageDays(),
  ]);
  return toSyncStatus(state, dirtyDays);
}

export async function clearSyncConnectionAndState(): Promise<void> {
  await Promise.all([
    chrome.storage.local.remove(SYNC_CONNECTION_KEY),
    chrome.storage.local.remove(SYNC_LOCK_KEY),
    writeSyncState({ ...EMPTY_SYNC_STATE }),
    writeDirtyUsageDays({}),
  ]);
}
