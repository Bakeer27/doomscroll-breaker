export const BLOCKED_UNTIL_KEY = 'blockedUntil';
export const BLOCKING_STATE_SCHEMA_VERSION = 2;

export interface BlockingState {
  schemaVersion: typeof BLOCKING_STATE_SCHEMA_VERSION;
  blockedUntil: Record<string, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTimestampMap(value: unknown): Record<string, number> {
  if (!isRecord(value)) {
    throw new Error('Stored blocked-until values have an invalid format.');
  }

  const parsed: Record<string, number> = {};
  for (const [domain, timestamp] of Object.entries(value)) {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
      throw new Error(
        `The blocked-until timestamp for "${domain}" is invalid.`,
      );
    }

    parsed[domain] = timestamp;
  }

  return parsed;
}

function parseBlockingState(value: unknown): BlockingState {
  if (
    !isRecord(value) ||
    (value.schemaVersion !== 1 &&
      value.schemaVersion !== BLOCKING_STATE_SCHEMA_VERSION)
  ) {
    throw new Error('Stored block state has an unsupported schema version.');
  }

  return {
    schemaVersion: BLOCKING_STATE_SCHEMA_VERSION,
    blockedUntil: parseTimestampMap(value.blockedUntil),
  };
}

export function createEmptyBlockingState(): BlockingState {
  return {
    schemaVersion: BLOCKING_STATE_SCHEMA_VERSION,
    blockedUntil: {},
  };
}

export async function readBlockingState(): Promise<BlockingState> {
  const stored = await chrome.storage.local.get(BLOCKED_UNTIL_KEY);
  const value = stored[BLOCKED_UNTIL_KEY];
  if (value === undefined) {
    const emptyState = createEmptyBlockingState();
    await chrome.storage.local.set({ [BLOCKED_UNTIL_KEY]: emptyState });
    return emptyState;
  }

  if (!isRecord(value)) {
    throw new Error('Stored block state has an unsupported schema version.');
  }

  const state = parseBlockingState(value);
  if (
    value.schemaVersion !== BLOCKING_STATE_SCHEMA_VERSION ||
    'hardBlockDates' in value
  ) {
    await chrome.storage.local.set({ [BLOCKED_UNTIL_KEY]: state });
  }
  return state;
}

export async function saveBlockingState(state: BlockingState): Promise<void> {
  const parsed = parseBlockingState(state);
  await chrome.storage.local.set({ [BLOCKED_UNTIL_KEY]: parsed });
}
