import { describe, expect, it } from 'vitest';

import { isTrackingPaused } from './pause';

describe('tracking pause decision', () => {
  it('is paused only before a valid pause deadline', () => {
    expect(isTrackingPaused(20_000, 19_999)).toBe(true);
    expect(isTrackingPaused(20_000, 20_000)).toBe(false);
    expect(isTrackingPaused(null, 19_999)).toBe(false);
  });
});
