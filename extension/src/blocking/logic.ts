export const BLOCK_RULE_ID_START = 1_000_000;
export const BLOCK_RULE_ID_CAPACITY = 100_000;
export const BLOCK_REGEX_RULE_CAPACITY = 1_000;
export const BLOCK_EXPIRY_ALARM_PREFIX = 'block-expiry:';
const BLOCK_RULE_REGEX_FILTER = '^(https?://.*)$';

export interface ReconciliationPlan {
  addRules: chrome.declarativeNetRequest.Rule[];
  clearDomains: string[];
  removeRuleIds: number[];
}

export function createBlockRuleIds(
  domains: readonly string[],
): Map<string, number> {
  // Sorted allocation keeps ids repeatable and unique inside this extension-owned range.
  const orderedDomains = [...new Set(domains)].sort();
  if (orderedDomains.length > BLOCK_RULE_ID_CAPACITY) {
    throw new RangeError('There are too many tracked domains for block rules.');
  }

  return new Map(
    orderedDomains.map((domain, index) => [
      domain,
      BLOCK_RULE_ID_START + index,
    ]),
  );
}

export function shouldDomainBeBlocked(
  blockedUntil: number | null | undefined,
  now: number,
): boolean {
  if (
    !Number.isFinite(now) ||
    (blockedUntil !== null &&
      blockedUntil !== undefined &&
      !Number.isFinite(blockedUntil))
  ) {
    throw new RangeError('Block deadlines must be valid timestamps.');
  }

  return (
    blockedUntil !== null && blockedUntil !== undefined && blockedUntil > now
  );
}

export function validateOriginalUrl(
  originalUrl: string,
  blockedDomain: string,
): string | null {
  try {
    const parsedUrl = new URL(originalUrl);
    if (
      (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') ||
      parsedUrl.username !== '' ||
      parsedUrl.password !== ''
    ) {
      return null;
    }

    const hostname = parsedUrl.hostname.toLowerCase().replace(/\.$/u, '');
    if (hostname !== blockedDomain && !hostname.endsWith(`.${blockedDomain}`)) {
      return null;
    }

    return parsedUrl.href;
  } catch {
    return null;
  }
}

export function createBlockRule(
  domain: string,
  id: number,
  blockedPageUrl: string,
): chrome.declarativeNetRequest.Rule {
  return {
    id,
    priority: domain.split('.').length,
    action: {
      type: 'redirect',
      redirect: {
        // The original URL is the final query suffix so its own query separators survive.
        regexSubstitution: `${blockedPageUrl}?domain=${encodeURIComponent(domain)}&url=\\1`,
      },
    },
    condition: {
      regexFilter: BLOCK_RULE_REGEX_FILTER,
      requestDomains: [domain],
      resourceTypes: ['main_frame'],
    },
  };
}

function isSameRule(
  actual: chrome.declarativeNetRequest.Rule,
  expected: chrome.declarativeNetRequest.Rule,
): boolean {
  const actualDomains = actual.condition.requestDomains ?? [];
  const expectedDomains = expected.condition.requestDomains ?? [];
  const actualTypes = actual.condition.resourceTypes ?? [];
  const expectedTypes = expected.condition.resourceTypes ?? [];

  return (
    actual.id === expected.id &&
    actual.priority === expected.priority &&
    actual.action.type === expected.action.type &&
    actual.action.redirect?.regexSubstitution ===
      expected.action.redirect?.regexSubstitution &&
    actual.condition.regexFilter === expected.condition.regexFilter &&
    actualDomains.length === expectedDomains.length &&
    actualDomains.every((domain, index) => domain === expectedDomains[index]) &&
    actualTypes.length === expectedTypes.length &&
    actualTypes.every((type, index) => type === expectedTypes[index])
  );
}

export function planBlockReconciliation(
  trackedDomains: readonly string[],
  permissionedDomains: readonly string[],
  blockedUntil: Readonly<Record<string, number>>,
  existingRules: readonly chrome.declarativeNetRequest.Rule[],
  blockedPageUrl: string,
  now: number,
): ReconciliationPlan {
  const tracked = new Set(trackedDomains);
  const permissioned = new Set(permissionedDomains);
  const ruleIds = createBlockRuleIds(trackedDomains);
  const expectedRules = new Map<number, chrome.declarativeNetRequest.Rule>();
  const clearDomains: string[] = [];

  for (const [domain, deadline] of Object.entries(blockedUntil)) {
    if (
      !tracked.has(domain) ||
      !permissioned.has(domain) ||
      !shouldDomainBeBlocked(deadline, now)
    ) {
      clearDomains.push(domain);
      continue;
    }

    const ruleId = ruleIds.get(domain);
    if (ruleId !== undefined) {
      expectedRules.set(
        ruleId,
        createBlockRule(domain, ruleId, blockedPageUrl),
      );
    }
  }

  if (expectedRules.size > BLOCK_REGEX_RULE_CAPACITY) {
    throw new RangeError(
      'There are more active blocks than Chrome can register as regex rules.',
    );
  }

  const ownedRules = existingRules.filter(
    (rule) =>
      rule.id >= BLOCK_RULE_ID_START &&
      rule.id < BLOCK_RULE_ID_START + BLOCK_RULE_ID_CAPACITY,
  );
  const existingById = new Map(ownedRules.map((rule) => [rule.id, rule]));
  const removeRuleIds: number[] = [];
  const addRules: chrome.declarativeNetRequest.Rule[] = [];

  for (const rule of ownedRules) {
    const expected = expectedRules.get(rule.id);
    if (!expected || !isSameRule(rule, expected)) {
      removeRuleIds.push(rule.id);
    }
  }

  for (const [ruleId, expected] of expectedRules) {
    const existing = existingById.get(ruleId);
    if (!existing || !isSameRule(existing, expected)) {
      addRules.push(expected);
    }
  }

  return {
    addRules,
    clearDomains: clearDomains.sort(),
    removeRuleIds: removeRuleIds.sort((left, right) => left - right),
  };
}
