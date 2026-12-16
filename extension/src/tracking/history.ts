import { getLocalDateKey } from './time';

export type UsageByDate = Record<string, Record<string, number>>;

export interface HistoryDay {
  date: string;
  totalSeconds: number;
  domains: Record<string, number>;
}

function isValidDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    return false;
  }

  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return getLocalDateKey(date.getTime()) === value;
}

export function getSevenDayHistory(
  usage: UsageByDate,
  now: number,
): HistoryDay[] {
  const currentDate = new Date(now);
  if (!Number.isFinite(currentDate.getTime())) {
    throw new RangeError('History timestamp must be valid.');
  }

  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(
      currentDate.getFullYear(),
      currentDate.getMonth(),
      currentDate.getDate() - 6 + index,
    );
    const dateKey = getLocalDateKey(date.getTime());
    const domains = { ...(usage[dateKey] ?? {}) };
    const totalSeconds = Object.values(domains).reduce(
      (total, seconds) => total + Math.floor(seconds),
      0,
    );

    return { date: dateKey, totalSeconds, domains };
  });
}

export function pruneDailyUsage(
  usage: UsageByDate,
  now: number,
  retentionDays = 30,
): UsageByDate {
  if (
    !Number.isInteger(retentionDays) ||
    retentionDays < 1 ||
    !Number.isFinite(now)
  ) {
    throw new RangeError(
      'Usage retention must use a valid date and day count.',
    );
  }

  const currentDate = new Date(now);
  const cutoffDate = new Date(
    currentDate.getFullYear(),
    currentDate.getMonth(),
    currentDate.getDate() - retentionDays,
  );
  const cutoffKey = getLocalDateKey(cutoffDate.getTime());

  return Object.fromEntries(
    Object.entries(usage).filter(
      ([date]) => isValidDateKey(date) && date >= cutoffKey,
    ),
  );
}
