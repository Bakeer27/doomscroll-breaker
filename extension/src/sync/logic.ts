import { validateSettings, type Settings } from '../settings/settings';

export interface UsageEntry {
  date: string;
  domain: string;
  seconds: number;
}

export interface ServerSettings {
  settings: Settings;
  updatedAt: string;
}

export type SyncResponseKind =
  | 'success'
  | 'unauthorized'
  | 'rate-limited'
  | 'bad-request'
  | 'server-error'
  | 'other-error';

export interface SyncFailureAction {
  errorCode: 'rate-limited' | 'server' | 'bad-request' | 'unauthorized';
  retry: boolean;
  requiresReconnect: boolean;
  pauseAutomaticRetries: boolean;
  retryDelayMs?: number;
}

const MAX_BACKOFF_MS = 60 * 60 * 1000;

export function validateBackendUrl(value: string): string {
  const input = value.trim().replace(/\/+$/u, '');
  let url: URL;
  try {
    if (!/^[a-z][a-z\d+.-]*:\/\/[^/?#]+$/iu.test(input)) {
      throw new Error('Backend URL must contain only an origin.');
    }
    url = new URL(input);
  } catch {
    throw new Error('Enter a valid backend origin.');
  }

  const isLoopback =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (
    (url.protocol !== 'https:' && !(isLoopback && url.protocol === 'http:')) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'Use an HTTPS backend origin. HTTP is allowed only for localhost or 127.0.0.1; paths and credentials are not allowed.',
    );
  }

  return url.origin;
}

export function splitUsageBatches(
  entries: readonly UsageEntry[],
  batchSize = 500,
): UsageEntry[][] {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
    throw new RangeError('Usage batch size must be between 1 and 500.');
  }

  const batches: UsageEntry[][] = [];
  for (let index = 0; index < entries.length; index += batchSize) {
    batches.push(entries.slice(index, index + batchSize));
  }
  return batches;
}

export function cleanSuccessfulDays(
  dirtyDays: Record<string, number>,
  attemptedVersions: Record<string, number>,
  successfulDays: readonly string[],
): Record<string, number> {
  const remaining = { ...dirtyDays };
  for (const date of successfulDays) {
    if (remaining[date] === attemptedVersions[date]) {
      delete remaining[date];
    }
  }
  return remaining;
}

export function calculateBackoffDelay(
  failureCount: number,
  randomValue = Math.random(),
  retryAfterMs?: number,
): number {
  if (!Number.isInteger(failureCount) || failureCount < 1) {
    throw new RangeError('Failure count must be a positive integer.');
  }
  if (!Number.isFinite(randomValue) || randomValue < 0 || randomValue > 1) {
    throw new RangeError('Random value must be between 0 and 1.');
  }

  if (retryAfterMs !== undefined) {
    return Math.max(0, retryAfterMs);
  }

  const exponentialDelay = Math.min(
    MAX_BACKOFF_MS,
    1000 * 2 ** Math.min(failureCount - 1, 16),
  );
  return Math.min(
    MAX_BACKOFF_MS,
    Math.round(exponentialDelay * (0.5 + randomValue)),
  );
}

export function parseRetryAfter(
  value: string | null,
  now = Date.now(),
): number | undefined {
  if (!value) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : undefined;
}

export function classifySyncResponse(status: number): SyncResponseKind {
  if (status >= 200 && status < 300) {
    return 'success';
  }
  if (status === 401) {
    return 'unauthorized';
  }
  if (status === 429) {
    return 'rate-limited';
  }
  if (status === 400) {
    return 'bad-request';
  }
  if (status >= 500) {
    return 'server-error';
  }
  return 'other-error';
}

export function getSyncFailureAction(
  status: number,
  failureCount: number,
  retryAfterHeader: string | null,
  randomValue = Math.random(),
  now = Date.now(),
): SyncFailureAction {
  const kind = classifySyncResponse(status);
  if (kind === 'unauthorized') {
    return {
      errorCode: 'unauthorized',
      retry: false,
      requiresReconnect: true,
      pauseAutomaticRetries: false,
    };
  }
  if (kind === 'rate-limited') {
    return {
      errorCode: 'rate-limited',
      retry: true,
      requiresReconnect: false,
      pauseAutomaticRetries: false,
      retryDelayMs:
        parseRetryAfter(retryAfterHeader, now) ??
        calculateBackoffDelay(failureCount, randomValue),
    };
  }
  if (kind === 'bad-request') {
    return {
      errorCode: 'bad-request',
      retry: false,
      requiresReconnect: false,
      pauseAutomaticRetries: true,
    };
  }
  if (kind === 'server-error') {
    return {
      errorCode: 'server',
      retry: true,
      requiresReconnect: false,
      pauseAutomaticRetries: false,
      retryDelayMs: calculateBackoffDelay(failureCount, randomValue),
    };
  }
  return {
    errorCode: 'server',
    retry: false,
    requiresReconnect: false,
    pauseAutomaticRetries: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateServerSettings(value: unknown): ServerSettings | null {
  if (!isRecord(value)) {
    throw new Error('The server settings response is invalid.');
  }
  if (value.payload === null && value.updatedAt === null) {
    return null;
  }
  if (
    typeof value.schemaVersion !== 'number' ||
    !isRecord(value.payload) ||
    typeof value.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.updatedAt))
  ) {
    throw new Error('The server settings response is invalid.');
  }

  const settings = validateSettings({
    schemaVersion: value.schemaVersion,
    sites: value.payload.sites,
    blockDurationMinutes: value.payload.blockDurationMinutes,
    continueMode: value.payload.continueMode,
  });
  return { settings, updatedAt: value.updatedAt };
}

export function extractConflictSettings(body: unknown): ServerSettings | null {
  if (!isRecord(body) || !isRecord(body.error)) {
    return null;
  }
  return validateServerSettings(body.error.current);
}

export function shouldAskForSettingsConflict(
  localSettingsExist: boolean,
  serverSettingsExist: boolean,
  knownServerUpdatedAt: string | null,
  currentServerUpdatedAt: string,
): boolean {
  return (
    localSettingsExist &&
    serverSettingsExist &&
    (knownServerUpdatedAt === null ||
      knownServerUpdatedAt !== currentServerUpdatedAt)
  );
}

export interface SyncLock {
  run<T>(task: () => Promise<T>): Promise<{ acquired: boolean; value?: T }>;
}

export function createSyncLock(): SyncLock {
  let locked = false;
  return {
    async run<T>(task: () => Promise<T>) {
      if (locked) {
        return { acquired: false };
      }

      locked = true;
      try {
        return { acquired: true, value: await task() };
      } finally {
        locked = false;
      }
    },
  };
}
