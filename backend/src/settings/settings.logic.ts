export function hasSettingsConflict(
  baseUpdatedAt: string | undefined,
  serverUpdatedAt: Date | null,
): boolean {
  if (!baseUpdatedAt || !serverUpdatedAt) {
    return false;
  }

  return new Date(baseUpdatedAt).getTime() < serverUpdatedAt.getTime();
}
