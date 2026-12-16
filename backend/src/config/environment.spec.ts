import { describe, expect, it } from 'vitest';

import { validateEnvironment } from './environment';

describe('environment validation', () => {
  it('requires an approved local database URL and defaults the port', () => {
    expect(
      validateEnvironment({
        DATABASE_URL:
          'postgresql://postgres:postgres@localhost:5432/doomscroll',
      }),
    ).toMatchObject({
      PORT: 3000,
      NODE_ENV: 'development',
      ALLOWED_ORIGINS: '',
    });

    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:pass@example.com/production',
      }),
    ).toThrow(/localhost/u);
  });

  it('rejects wildcard CORS and accepts a valid extension origin', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL:
          'postgresql://postgres:postgres@localhost:5432/doomscroll',
        NODE_ENV: 'production',
        ALLOWED_ORIGINS: '*',
      }),
    ).toThrow(/Wildcard/u);

    expect(() =>
      validateEnvironment({
        DATABASE_URL:
          'postgresql://postgres:postgres@localhost:5432/doomscroll',
        ALLOWED_ORIGINS: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
      }),
    ).not.toThrow();
  });
});
