import { pruneDailyUsage } from '../tracking/history';
import {
  markUsageDaysDirty,
  readDirtyUsageDays,
  writeDirtyUsageDays,
} from '../sync/state';

export const DAILY_USAGE_KEY = 'dailyUsage';
export const TRACKING_SESSION_KEY = 'trackingSession';
export const UNLOCKS_UNTIL_KEY = 'unlocksUntil';
export const OVERLAY_PAUSED_TABS_KEY = 'overlayPausedTabIds';
export const PAUSED_UNTIL_KEY = 'pausedUntil';

export type DailyUsage = Record<string, Record<string, number>>;

export interface TrackingCheckpoint {
  lastEvaluatedAt: number;
  activeDomain: string | null;
  remainderMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseDailyUsage(value: unknown): DailyUsage {
  if (value === undefined) {
    return {};
  }

  if (!isRecord(value)) {
    throw new Error('Stored daily usage has an invalid format.');
  }

  const usage: DailyUsage = {};

  for (const [date, domains] of Object.entries(value)) {
    if (!isRecord(domains)) {
      throw new Error(`Stored usage for "${date}" has an invalid format.`);
    }

    usage[date] = {};
    for (const [domain, seconds] of Object.entries(domains)) {
      if (
        typeof seconds !== 'number' ||
        !Number.isFinite(seconds) ||
        seconds < 0
      ) {
        throw new Error(
          `Stored usage for "${domain}" on "${date}" is invalid.`,
        );
      }

      usage[date][domain] = Math.floor(seconds);
    }
  }

  return usage;
}

function parseCheckpoint(value: unknown): TrackingCheckpoint | null {
  if (value === undefined) {
    return null;
  }

  if (
    !isRecord(value) ||
    typeof value.lastEvaluatedAt !== 'number' ||
    !Number.isFinite(value.lastEvaluatedAt) ||
    (value.activeDomain !== null && typeof value.activeDomain !== 'string') ||
    (value.remainderMs !== undefined &&
      (typeof value.remainderMs !== 'number' ||
        !Number.isFinite(value.remainderMs) ||
        value.remainderMs < 0 ||
        value.remainderMs >= 1000))
  ) {
    throw new Error('Stored tracking checkpoint has an invalid format.');
  }

  return {
    lastEvaluatedAt: value.lastEvaluatedAt,
    activeDomain: value.activeDomain,
    remainderMs: value.remainderMs ?? 0,
  };
}

export async function getDailyUsage(): Promise<DailyUsage> {
  const stored = await chrome.storage.local.get(DAILY_USAGE_KEY);
  const rawUsage = stored[DAILY_USAGE_KEY];
  const usage = parseDailyUsage(rawUsage);

  if (
    rawUsage !== undefined &&
    JSON.stringify(rawUsage) !== JSON.stringify(usage)
  ) {
    await chrome.storage.local.set({ [DAILY_USAGE_KEY]: usage });
  }

  return usage;
}

export async function saveDailyUsage(usage: DailyUsage): Promise<void> {
  const [stored, parsedUsage] = await Promise.all([
    chrome.storage.local.get(DAILY_USAGE_KEY),
    Promise.resolve(parseDailyUsage(usage)),
  ]);
  const previous = parseDailyUsage(stored[DAILY_USAGE_KEY]);
  const changedDates = new Set([
    ...Object.keys(previous),
    ...Object.keys(parsedUsage),
  ]);
  const dirtyDates = Array.from(changedDates).filter(
    (date) =>
      JSON.stringify(previous[date] ?? {}) !==
      JSON.stringify(parsedUsage[date] ?? {}),
  );

  await chrome.storage.local.set({
    [DAILY_USAGE_KEY]: parsedUsage,
  });
  await markUsageDaysDirty(dirtyDates);
}

export async function pruneStoredDailyUsage(now = Date.now()): Promise<void> {
  const usage = await getDailyUsage();
  const prunedUsage = pruneDailyUsage(usage, now);
  if (JSON.stringify(usage) !== JSON.stringify(prunedUsage)) {
    await saveDailyUsage(prunedUsage);
  }

  const dirtyDays = await readDirtyUsageDays();
  const retainedDates = new Set(Object.keys(prunedUsage));
  const retainedDirtyDays = Object.fromEntries(
    Object.entries(dirtyDays.days).filter(([date]) => retainedDates.has(date)),
  );
  if (JSON.stringify(dirtyDays.days) !== JSON.stringify(retainedDirtyDays)) {
    await writeDirtyUsageDays(retainedDirtyDays);
  }
}

export async function getPausedUntil(): Promise<number | null> {
  const stored = await chrome.storage.local.get(PAUSED_UNTIL_KEY);
  const value = stored[PAUSED_UNTIL_KEY];
  if (value === undefined) {
    return null;
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Stored tracking pause deadline has an invalid format.');
  }

  return value;
}

export async function savePausedUntil(
  pausedUntil: number | null,
): Promise<void> {
  if (pausedUntil === null) {
    await chrome.storage.local.remove(PAUSED_UNTIL_KEY);
    return;
  }

  if (!Number.isFinite(pausedUntil)) {
    throw new RangeError('Tracking pause deadline must be a valid timestamp.');
  }

  await chrome.storage.local.set({ [PAUSED_UNTIL_KEY]: pausedUntil });
}

export async function getTrackingCheckpoint(): Promise<TrackingCheckpoint | null> {
  const stored = await chrome.storage.session.get(TRACKING_SESSION_KEY);
  return parseCheckpoint(stored[TRACKING_SESSION_KEY]);
}

export async function saveTrackingCheckpoint(
  checkpoint: TrackingCheckpoint,
): Promise<void> {
  await chrome.storage.session.set({ [TRACKING_SESSION_KEY]: checkpoint });
}

export async function getUnlocksUntil(): Promise<Record<string, number>> {
  const stored = await chrome.storage.local.get(UNLOCKS_UNTIL_KEY);
  const value = stored[UNLOCKS_UNTIL_KEY];

  if (value === undefined) {
    return {};
  }

  if (!isRecord(value)) {
    throw new Error('Stored unlock deadlines have an invalid format.');
  }

  const unlocks: Record<string, number> = {};
  for (const [domain, timestamp] of Object.entries(value)) {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
      throw new Error(`The unlock deadline for "${domain}" is invalid.`);
    }

    unlocks[domain] = timestamp;
  }

  return unlocks;
}

export async function saveUnlockUntil(
  domain: string,
  timestamp: number,
): Promise<void> {
  if (!Number.isFinite(timestamp)) {
    throw new RangeError('Unlock deadline must be a valid timestamp.');
  }

  const unlocks = await getUnlocksUntil();
  unlocks[domain] = timestamp;
  await chrome.storage.local.set({ [UNLOCKS_UNTIL_KEY]: unlocks });
}

export async function getOverlayPausedTabIds(): Promise<number[]> {
  const stored = await chrome.storage.session.get(OVERLAY_PAUSED_TABS_KEY);
  const value = stored[OVERLAY_PAUSED_TABS_KEY];

  if (value === undefined) {
    return [];
  }

  if (
    !Array.isArray(value) ||
    value.some((tabId) => typeof tabId !== 'number' || !Number.isInteger(tabId))
  ) {
    throw new Error('Stored overlay pause state has an invalid format.');
  }

  return [...new Set(value)];
}

export async function saveOverlayPausedTabIds(
  tabIds: readonly number[],
): Promise<void> {
  await chrome.storage.session.set({
    [OVERLAY_PAUSED_TABS_KEY]: [...new Set(tabIds)],
  });
}
