import { describe, expect, it } from 'vitest';

import { normalizeDomain, resolveTrackedDomain } from './domain';

describe('normalizeDomain', () => {
  it('strips URL details, whitespace, and the www subdomain', () => {
    expect(normalizeDomain('  HTTPS://WWW.YouTube.com/watch?v=example  ')).toBe(
      'youtube.com',
    );
  });

  it('rejects malformed hosts and non-web protocols', () => {
    expect(normalizeDomain('not a domain')).toBeNull();
    expect(normalizeDomain('https://bad..example')).toBeNull();
    expect(normalizeDomain('chrome://settings')).toBeNull();
  });
});

describe('resolveTrackedDomain', () => {
  it('matches a tracked domain and its subdomains on label boundaries', () => {
    expect(resolveTrackedDomain('www.youtube.com', ['youtube.com'])).toBe(
      'youtube.com',
    );
    expect(resolveTrackedDomain('youtube.com.evil.test', ['youtube.com'])).toBe(
      null,
    );
  });

  it('prefers the most specific configured domain', () => {
    expect(
      resolveTrackedDomain('old.reddit.com', ['reddit.com', 'old.reddit.com']),
    ).toBe('old.reddit.com');
  });
});
