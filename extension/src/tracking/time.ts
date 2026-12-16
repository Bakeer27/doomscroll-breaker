export interface UsageIncrement {
  date: string;
  domain: string;
  seconds: number;
}

export interface SplitElapsedResult {
  increments: UsageIncrement[];
  remainderMs: number;
}

export function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError('Duration must be a non-negative number of seconds.');
  }

  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);

  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes > 0) {
    return `${minutes}m`;
  }

  return `${totalSeconds}s`;
}

export function getLocalDateKey(timestamp: number): string {
  const date = new Date(timestamp);

  if (!Number.isFinite(date.getTime())) {
    throw new RangeError('Timestamp must be a valid time.');
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

export function getNextLocalMidnight(timestamp: number): number {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError('Timestamp must be a valid time.');
  }

  const nextMidnight = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + 1,
  ).getTime();
  if (!Number.isFinite(nextMidnight)) {
    throw new RangeError('Next local midnight must be a valid time.');
  }

  return nextMidnight;
}

export function getCreditableElapsedMs(
  previousTimestamp: number,
  now: number,
  alarmIntervalMs: number,
): number {
  if (
    !Number.isFinite(previousTimestamp) ||
    !Number.isFinite(now) ||
    !Number.isFinite(alarmIntervalMs) ||
    alarmIntervalMs <= 0
  ) {
    throw new RangeError('Tracking timestamps and interval must be valid.');
  }

  const elapsed = now - previousTimestamp;

  // Alarm intervals bound normal gaps; discard long gaps rather than count sleep or browser downtime.
  if (elapsed <= 0 || elapsed > alarmIntervalMs * 2) {
    return 0;
  }

  return Math.min(elapsed, alarmIntervalMs);
}

export function splitElapsedByLocalDay(
  domain: string,
  startTimestamp: number,
  durationMs: number,
): UsageIncrement[] {
  if (!Number.isFinite(startTimestamp) || !Number.isFinite(durationMs)) {
    throw new RangeError('Tracking timestamps and duration must be valid.');
  }

  if (durationMs <= 0) {
    return [];
  }

  const increments: UsageIncrement[] = [];
  const endTimestamp = startTimestamp + durationMs;
  let cursor = startTimestamp;

  while (cursor < endTimestamp) {
    // Constructing the next local midnight this way correctly handles DST changes.
    const nextMidnight = getNextLocalMidnight(cursor);
    const segmentEnd = Math.min(endTimestamp, nextMidnight);

    increments.push({
      date: getLocalDateKey(cursor),
      domain,
      // Local usage buckets are integer seconds; discard the partial second.
      seconds: Math.floor((segmentEnd - cursor) / 1000),
    });

    cursor = segmentEnd;
  }

  return increments;
}

export function splitElapsedByLocalDayWithRemainder(
  domain: string,
  startTimestamp: number,
  durationMs: number,
  initialRemainderMs = 0,
): SplitElapsedResult {
  if (
    !Number.isFinite(startTimestamp) ||
    !Number.isFinite(durationMs) ||
    !Number.isFinite(initialRemainderMs) ||
    initialRemainderMs < 0
  ) {
    throw new RangeError(
      'Tracking timestamps, duration, and remainder must be valid.',
    );
  }

  const normalizedInitialRemainderMs = Math.min(
    999,
    Math.max(0, Math.floor(initialRemainderMs)),
  );

  if (durationMs <= 0) {
    return {
      increments: [],
      remainderMs: initialRemainderMs === 0 ? 0 : normalizedInitialRemainderMs,
    };
  }

  const increments: UsageIncrement[] = [];
  const endTimestamp = startTimestamp + durationMs;
  let cursor = startTimestamp;
  let carryMs = normalizedInitialRemainderMs;

  while (cursor < endTimestamp) {
    // Constructing the next local midnight this way correctly handles DST changes.
    const nextMidnight = getNextLocalMidnight(cursor);
    const segmentEnd = Math.min(endTimestamp, nextMidnight);
    const segmentMs = segmentEnd - cursor + carryMs;
    const wholeSeconds = Math.floor(segmentMs / 1000);
    carryMs = segmentMs - wholeSeconds * 1000;

    if (wholeSeconds > 0) {
      increments.push({
        date: getLocalDateKey(cursor),
        domain,
        seconds: wholeSeconds,
      });
    }

    cursor = segmentEnd;
  }

  return {
    increments,
    remainderMs: carryMs,
  };
}
