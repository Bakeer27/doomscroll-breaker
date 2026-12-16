const LOCAL_DATABASES = new Set(['doomscroll', 'doomscroll_test']);
const ALLOWED_EXTENSION_ID = /^[a-p]{32}$/u;

export interface ValidatedEnvironment {
  DATABASE_URL: string;
  PORT: number;
  NODE_ENV: string;
  ALLOWED_ORIGINS: string;
}

export function assertLocalDatabaseUrl(
  value: string,
  allowedDatabases: ReadonlySet<string> = LOCAL_DATABASES,
): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL.');
  }

  const databaseName = url.pathname.slice(1);
  // This phase deliberately refuses remote hosts and unknown database names.
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== 'localhost' ||
    url.port !== '5432' ||
    !allowedDatabases.has(databaseName)
  ) {
    throw new Error(
      'DATABASE_URL must target localhost:5432 and an approved Doomscroll database.',
    );
  }

  return url;
}

function validateOriginList(value: string, nodeEnv: string): void {
  const origins = value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (nodeEnv === 'production' && origins.includes('*')) {
    throw new Error('Wildcard CORS origins are not allowed in production.');
  }
  if (origins.includes('*')) {
    throw new Error('Wildcard CORS origins are not supported.');
  }

  for (const origin of origins) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`ALLOWED_ORIGINS contains an invalid origin: ${origin}`);
    }

    const isExtensionOrigin =
      url.protocol === 'chrome-extension:' &&
      ALLOWED_EXTENSION_ID.test(url.hostname) &&
      (url.pathname === '' || url.pathname === '/');
    const isHttpOrigin =
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.origin === origin;

    if (!isExtensionOrigin && !isHttpOrigin) {
      throw new Error(`ALLOWED_ORIGINS contains an invalid origin: ${origin}`);
    }
  }
}

export function validateEnvironment(
  environment: Record<string, unknown>,
): ValidatedEnvironment {
  const databaseUrl = environment.DATABASE_URL;
  if (typeof databaseUrl !== 'string' || databaseUrl.trim() === '') {
    throw new Error('DATABASE_URL is required.');
  }
  assertLocalDatabaseUrl(databaseUrl);

  const rawPort = environment.PORT ?? '3000';
  const port = typeof rawPort === 'number' ? rawPort : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  const nodeEnv =
    typeof environment.NODE_ENV === 'string'
      ? environment.NODE_ENV
      : 'development';
  const allowedOrigins =
    typeof environment.ALLOWED_ORIGINS === 'string'
      ? environment.ALLOWED_ORIGINS
      : '';
  validateOriginList(allowedOrigins, nodeEnv);

  return {
    DATABASE_URL: databaseUrl,
    PORT: port,
    NODE_ENV: nodeEnv,
    ALLOWED_ORIGINS: allowedOrigins,
  };
}

export function parseAllowedOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}
