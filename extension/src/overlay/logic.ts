export const UNLOCK_DURATION_MS = 5 * 60_000;

function isRepeatedSequence(characters: readonly string[]): boolean {
  for (
    let unitLength = 1;
    unitLength <= characters.length / 2;
    unitLength += 1
  ) {
    if (characters.length % unitLength !== 0) {
      continue;
    }

    const isRepeated = characters.every(
      (character, index) => character === characters[index % unitLength],
    );

    if (isRepeated) {
      return true;
    }
  }

  return false;
}

export function isValidUnlockSentence(sentence: string): boolean {
  const normalized = sentence.trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
  const characters = Array.from(normalized);
  const meaningfulCharacters = characters.filter((character) =>
    /[\p{L}\p{N}]/u.test(character),
  );
  const distinctCharacters = new Set(meaningfulCharacters);

  if (
    characters.length < 20 ||
    meaningfulCharacters.length < 10 ||
    distinctCharacters.size < 4 ||
    isRepeatedSequence(characters)
  ) {
    return false;
  }

  const words = normalized.split(' ');
  for (let unitLength = 1; unitLength <= words.length / 2; unitLength += 1) {
    if (
      words.length % unitLength === 0 &&
      words.every((word, index) => word === words[index % unitLength])
    ) {
      return false;
    }
  }

  return true;
}

export function createUnlockUntil(now: number): number {
  if (!Number.isFinite(now)) {
    throw new RangeError('Unlock time must be a valid timestamp.');
  }

  return now + UNLOCK_DURATION_MS;
}

export function isDomainOverLimit(
  secondsUsed: number,
  dailyLimitMinutes: number,
  unlockUntil: number | null,
  now: number,
): boolean {
  if (
    !Number.isFinite(secondsUsed) ||
    secondsUsed < 0 ||
    !Number.isFinite(dailyLimitMinutes) ||
    dailyLimitMinutes <= 0 ||
    !Number.isFinite(now) ||
    (unlockUntil !== null && !Number.isFinite(unlockUntil))
  ) {
    throw new RangeError('Usage, limit, and unlock timestamps must be valid.');
  }

  const isUnlocked = unlockUntil !== null && now < unlockUntil;
  return !isUnlocked && secondsUsed >= dailyLimitMinutes * 60;
}
