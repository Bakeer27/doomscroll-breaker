import { describe, expect, it, vi } from 'vitest';

import {
  formatSeconds,
  getCreditableElapsedMs,
  getLocalDateKey,
  getNextLocalMidnight,
  splitElapsedByLocalDay,
  splitElapsedByLocalDayWithRemainder,
} from './time';

describe('tracking time helpers', () => {
  it('formats durations using hours, minutes, and seconds', () => {
    expect(formatSeconds(3600)).toBe('1h 00m');
    expect(formatSeconds(3900)).toBe('1h 05m');
    expect(formatSeconds(13 * 60 * 60 + 5 * 60)).toBe('13h 05m');
    expect(formatSeconds(2520)).toBe('42m');
    expect(formatSeconds(35)).toBe('35s');
  });

  it('uses the local calendar date for daily storage keys', () => {
    const timestamp = new Date(2026, 10, 30, 12).getTime();

    expect(getLocalDateKey(timestamp)).toBe('2026-11-30');
  });

  it.each([
    { year: 2026, month: 2, day: 8, durationHours: 23 },
    { year: 2026, month: 10, day: 1, durationHours: 25 },
  ])(
    'calculates the next local midnight across a $durationHours-hour DST day',
    ({ year, month, day, durationHours }) => {
      vi.stubEnv('TZ', 'America/New_York');
      try {
        const start = new Date(year, month, day, 0).getTime();
        const expected = new Date(year, month, day + 1, 0).getTime();

        expect(getNextLocalMidnight(start)).toBe(expected);
        expect(expected - start).toBe(durationHours * 60 * 60 * 1000);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it('caps alarm delays and drops long suspension gaps', () => {
    const minute = 60_000;

    expect(getCreditableElapsedMs(0, 45_000, minute)).toBe(45_000);
    expect(getCreditableElapsedMs(0, 90_000, minute)).toBe(minute);
    expect(getCreditableElapsedMs(0, 180_000, minute)).toBe(0);
  });

  it('splits usage that crosses local midnight into the correct days', () => {
    const start = new Date(2026, 10, 30, 23, 59, 30).getTime();

    expect(splitElapsedByLocalDay('youtube.com', start, 60_000)).toEqual([
      { date: '2026-11-30', domain: 'youtube.com', seconds: 30 },
      { date: '2026-12-01', domain: 'youtube.com', seconds: 30 },
    ]);
  });

  it('stores elapsed usage as whole seconds', () => {
    const start = new Date(2026, 10, 30, 12).getTime();

    expect(
      splitElapsedByLocalDay('youtube.com', start, 85_047)[0]?.seconds,
    ).toBe(85);
  });

  it('carries sub-second remainders across short intervals and local midnight', () => {
    const first = splitElapsedByLocalDayWithRemainder(
      'youtube.com',
      new Date(2026, 10, 30, 12, 0, 0, 0).getTime(),
      600,
      0,
    );
    expect(first).toEqual({ increments: [], remainderMs: 600 });

    const second = splitElapsedByLocalDayWithRemainder(
      'youtube.com',
      new Date(2026, 10, 30, 12, 0, 0, 600).getTime(),
      600,
      first.remainderMs,
    );
    expect(second).toEqual({
      increments: [{ date: '2026-11-30', domain: 'youtube.com', seconds: 1 }],
      remainderMs: 200,
    });

    const midnightStart = new Date(2026, 10, 30, 23, 59, 59, 400).getTime();
    const crossing = splitElapsedByLocalDayWithRemainder(
      'youtube.com',
      midnightStart,
      1_200,
      700,
    );
    expect(crossing).toEqual({
      increments: [
        { date: '2026-11-30', domain: 'youtube.com', seconds: 1 },
        { date: '2026-12-01', domain: 'youtube.com', seconds: 0 + 0 },
      ].filter((entry) => entry.seconds > 0),
      remainderMs: 900,
    });
  });
});
