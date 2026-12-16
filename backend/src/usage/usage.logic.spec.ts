import { describe, expect, it } from 'vitest';

import {
  buildUsageSummary,
  mergeUsageEntries,
  shiftDateKey,
} from './usage.logic';

describe('usage synchronization helpers', () => {
  it('keeps the greatest value among duplicate daily totals', () => {
    expect(
      mergeUsageEntries([
        { date: '2026-03-01', domain: 'youtube.com', seconds: 100 },
        { date: '2026-03-01', domain: 'youtube.com', seconds: 60 },
        { date: '2026-03-01', domain: 'reddit.com', seconds: 20 },
      ]),
    ).toEqual([
      { date: '2026-03-01', domain: 'youtube.com', seconds: 100 },
      { date: '2026-03-01', domain: 'reddit.com', seconds: 20 },
    ]);
  });

  it('zero-fills missing days and aggregates per-domain totals', () => {
    const summary = buildUsageSummary(
      [
        { date: '2026-03-01', domain: 'youtube.com', seconds: 60 },
        { date: '2026-03-01', domain: 'reddit.com', seconds: 30 },
        { date: '2026-02-28', domain: 'youtube.com', seconds: 15 },
      ],
      3,
      '2026-03-01',
    );

    expect(summary.days).toEqual([
      { date: '2026-02-27', totalSeconds: 0, domains: {} },
      {
        date: '2026-02-28',
        totalSeconds: 15,
        domains: { 'youtube.com': 15 },
      },
      {
        date: '2026-03-01',
        totalSeconds: 90,
        domains: { 'youtube.com': 60, 'reddit.com': 30 },
      },
    ]);
    expect(summary.totalsByDomain).toEqual({
      'youtube.com': 75,
      'reddit.com': 30,
    });
  });

  it('shifts date keys as calendar dates without applying a timezone offset', () => {
    expect(shiftDateKey('2026-03-01', -1)).toBe('2026-02-28');
  });
});
