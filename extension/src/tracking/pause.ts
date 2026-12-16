export const TRACKING_PAUSE_DURATION_MS = 60 * 60_000;

export function isTrackingPaused(
  pausedUntil: number | null | undefined,
  now: number,
): boolean {
  if (
    !Number.isFinite(now) ||
    (pausedUntil !== null &&
      pausedUntil !== undefined &&
      !Number.isFinite(pausedUntil))
  ) {
    throw new RangeError('Pause deadlines must be valid timestamps.');
  }

  return pausedUntil !== null && pausedUntil !== undefined && pausedUntil > now;
}

export function createPauseUntil(now: number): number {
  if (!Number.isFinite(now)) {
    throw new RangeError('Pause time must be a valid timestamp.');
  }

  return now + TRACKING_PAUSE_DURATION_MS;
}
