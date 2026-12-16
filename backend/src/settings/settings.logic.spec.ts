import { describe, expect, it } from 'vitest';

import { hasSettingsConflict } from './settings.logic';

describe('settings conflict detection', () => {
  const serverUpdatedAt = new Date('2026-03-01T10:00:00.000Z');

  it('reports a conflict only when the base version is older', () => {
    expect(
      hasSettingsConflict('2026-03-01T09:59:59.999Z', serverUpdatedAt),
    ).toBe(true);
    expect(
      hasSettingsConflict('2026-03-01T10:00:00.000Z', serverUpdatedAt),
    ).toBe(false);
    expect(hasSettingsConflict(undefined, serverUpdatedAt)).toBe(false);
    expect(hasSettingsConflict('2026-03-01T00:00:00.000Z', null)).toBe(false);
  });
});
