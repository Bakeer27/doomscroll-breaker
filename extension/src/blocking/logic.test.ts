import { describe, expect, it } from 'vitest';

import {
  BLOCK_RULE_ID_START,
  createBlockRule,
  createBlockRuleIds,
  planBlockReconciliation,
  shouldDomainBeBlocked,
  validateOriginalUrl,
} from './logic';

const blockedPageUrl = 'chrome-extension://test-id/blocked.html';

describe('dynamic block rules', () => {
  it('creates stable, collision-free rule ids from the tracked domain list', () => {
    const first = createBlockRuleIds(['youtube.com', 'reddit.com']);
    const reordered = createBlockRuleIds(['reddit.com', 'youtube.com']);

    expect(first).toEqual(reordered);
    expect(new Set(first.values()).size).toBe(first.size);
    expect(first.get('reddit.com')).toBe(BLOCK_RULE_ID_START);
  });

  it('matches only the main frame and gives more specific domains priority', () => {
    const parent = createBlockRule('example.com', 1, blockedPageUrl);
    const child = createBlockRule('video.example.com', 2, blockedPageUrl);

    expect(parent.condition.resourceTypes).toEqual(['main_frame']);
    expect(child.priority ?? 0).toBeGreaterThan(parent.priority ?? 0);
  });

  it('plans removal for expired rules and preserves active rules', () => {
    const activeRule = createBlockRule('reddit.com', 1_000_000, blockedPageUrl);
    const expiredPlan = planBlockReconciliation(
      ['reddit.com'],
      ['reddit.com'],
      { 'reddit.com': 9_999 },
      [activeRule],
      blockedPageUrl,
      10_000,
    );
    const activePlan = planBlockReconciliation(
      ['reddit.com'],
      ['reddit.com'],
      { 'reddit.com': 20_000 },
      [activeRule],
      blockedPageUrl,
      10_000,
    );

    expect(expiredPlan.clearDomains).toEqual(['reddit.com']);
    expect(expiredPlan.removeRuleIds).toEqual([1_000_000]);
    expect(expiredPlan.addRules).toEqual([]);
    expect(activePlan).toEqual({
      addRules: [],
      clearDomains: [],
      removeRuleIds: [],
    });
  });

  it('plans an add when an active block has no dynamic rule', () => {
    const plan = planBlockReconciliation(
      ['reddit.com'],
      ['reddit.com'],
      { 'reddit.com': 20_000 },
      [],
      blockedPageUrl,
      10_000,
    );

    expect(plan.addRules).toEqual([
      createBlockRule('reddit.com', 1_000_000, blockedPageUrl),
    ]);
  });
});

describe('block decisions and return URL validation', () => {
  it('blocks only before the stored deadline', () => {
    expect(shouldDomainBeBlocked(20_000, 19_999)).toBe(true);
    expect(shouldDomainBeBlocked(20_000, 20_000)).toBe(false);
    expect(shouldDomainBeBlocked(undefined, 20_000)).toBe(false);
  });

  it('allows the blocked domain and its subdomains as return URLs', () => {
    expect(
      validateOriginalUrl(
        'https://www.example.com/feed?sort=recent',
        'example.com',
      ),
    ).toBe('https://www.example.com/feed?sort=recent');
  });

  it('rejects unsafe schemes and lookalike domains', () => {
    expect(
      validateOriginalUrl('javascript:alert(1)', 'example.com'),
    ).toBeNull();
    expect(
      validateOriginalUrl('https://user@example.com/private', 'example.com'),
    ).toBeNull();
    expect(
      validateOriginalUrl('https://example.com.attacker.test/', 'example.com'),
    ).toBeNull();
  });
});
