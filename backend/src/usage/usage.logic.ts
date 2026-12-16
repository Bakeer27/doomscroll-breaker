import type { UsageEntryDto } from './dto/usage-entry.dto';

export interface UsageSummaryRow {
  date: string;
  domain: string;
  seconds: number;
}

export interface UsageSummaryDay {
  date: string;
  totalSeconds: number;
  domains: Record<string, number>;
}

export interface UsageSummary {
  days: UsageSummaryDay[];
  totalsByDomain: Record<string, number>;
}

export function mergeUsageEntries(
  entries: readonly UsageEntryDto[],
): UsageEntryDto[] {
  const merged = new Map<string, UsageEntryDto>();

  for (const entry of entries) {
    const key = `${entry.date}\u0000${entry.domain}`;
    const existing = merged.get(key);
    if (!existing || entry.seconds > existing.seconds) {
      merged.set(key, { ...entry });
    }
  }

  return [...merged.values()];
}

export function shiftDateKey(dateKey: string, offsetDays: number): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + offsetDays));
  return shifted.toISOString().slice(0, 10);
}

export function getCurrentDateKey(now = new Date()): string {
  // Date keys remain literal calendar dates; stored device dates are never parsed as instants.
  return now.toISOString().slice(0, 10);
}

export function buildUsageSummary(
  rows: readonly UsageSummaryRow[],
  days: number,
  endDateKey: string,
): UsageSummary {
  const summaryDays = Array.from({ length: days }, (_, index) => {
    const date = shiftDateKey(endDateKey, index - days + 1);
    const day: UsageSummaryDay = { date, totalSeconds: 0, domains: {} };
    return day;
  });
  const byDate = new Map(summaryDays.map((day) => [day.date, day]));
  const totalsByDomain: Record<string, number> = {};

  for (const row of rows) {
    const day = byDate.get(row.date);
    if (!day) {
      continue;
    }

    day.domains[row.domain] = (day.domains[row.domain] ?? 0) + row.seconds;
    day.totalSeconds += row.seconds;
    totalsByDomain[row.domain] =
      (totalsByDomain[row.domain] ?? 0) + row.seconds;
  }

  return { days: summaryDays, totalsByDomain };
}
