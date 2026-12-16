import { describe, expect, it } from 'vitest';

import { getSevenDayHistory, pruneDailyUsage } from './history';

describe('seven-day history', () => {
  it('zero-fills local days across a midnight boundary', () => {
    const now = new Date(2026, 2, 1, 0, 1).getTime();
    const history = getSevenDayHistory(
      {
        '2026-02-28': { 'youtube.com': 60, 'reddit.com': 30 },
        '2026-03-01': { 'youtube.com': 15 },
      },
      now,
    );

    expect(history).toHaveLength(7);
    expect(history[0]).toEqual({
      date: '2026-02-23',
      totalSeconds: 0,
      domains: {},
    });
    expect(history[5]).toEqual({
      date: '2026-02-28',
      totalSeconds: 90,
      domains: { 'youtube.com': 60, 'reddit.com': 30 },
    });
    expect(history[6]).toEqual({
      date: '2026-03-01',
      totalSeconds: 15,
      domains: { 'youtube.com': 15 },
    });
  });
});

describe('daily usage pruning', () => {
  it('removes days older than the local retention cutoff', () => {
    const now = new Date(2026, 10, 30, 12).getTime();
    const usage = {
      '2026-10-30': { 'youtube.com': 10 },
      '2026-10-31': { 'youtube.com': 20 },
      '2026-11-30': { reddit: 30 },
      invalid: { reddit: 40 },
    };

    expect(pruneDailyUsage(usage, now)).toEqual({
      '2026-10-31': { 'youtube.com': 20 },
      '2026-11-30': { reddit: 30 },
    });
  });
});
