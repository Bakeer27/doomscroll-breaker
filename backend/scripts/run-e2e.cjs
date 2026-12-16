const path = require('node:path');
const { spawnSync } = require('node:child_process');

const backendDirectory = path.resolve(__dirname, '..');
const testDatabaseUrl =
  'postgresql://postgres:postgres@localhost:5432/doomscroll_test';

function assertTestDatabase(value) {
  const url = new URL(value);
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== 'localhost' ||
    url.port !== '5432' ||
    url.pathname !== '/doomscroll_test'
  ) {
    throw new Error(
      'E2E tests are restricted to localhost:5432/doomscroll_test.',
    );
  }
}

function runNode(script, args, environment) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: backendDirectory,
    env: environment,
    stdio: 'inherit',
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

try {
  // Force the test target so reset cannot inherit a development or remote URL.
  assertTestDatabase(testDatabaseUrl);
  const environment = {
    ...process.env,
    DATABASE_URL: testDatabaseUrl,
    NODE_ENV: 'test',
    ALLOWED_ORIGINS: '',
  };
  const prismaCli = require.resolve('prisma/build/index.js');
  const vitestPackage = require.resolve('vitest/package.json');
  const vitestCli = path.join(path.dirname(vitestPackage), 'vitest.mjs');

  runNode(
    prismaCli,
    [
      'migrate',
      'reset',
      '--force',
      '--skip-seed',
      '--schema',
      'prisma/schema.prisma',
    ],
    environment,
  );
  runNode(vitestCli, ['run', '--config', 'vitest.e2e.config.ts'], environment);
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'The local E2E run failed.',
  );
  process.exitCode = 1;
}
