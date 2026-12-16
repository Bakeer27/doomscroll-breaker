const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dotenv = require('dotenv');

const backendDirectory = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(backendDirectory, '.env') });

function assertDevelopmentDatabase() {
  const value = process.env.DATABASE_URL;
  if (!value) {
    throw new Error('Set DATABASE_URL in backend\\.env before running Prisma.');
  }

  const url = new URL(value);
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== 'localhost' ||
    url.port !== '5432' ||
    url.pathname !== '/doomscroll'
  ) {
    throw new Error('This command is restricted to localhost:5432/doomscroll.');
  }
}

try {
  assertDevelopmentDatabase();
  const prismaCli = require.resolve('prisma/build/index.js');
  const result = spawnSync(
    process.execPath,
    [prismaCli, ...process.argv.slice(2)],
    {
      cwd: backendDirectory,
      env: process.env,
      stdio: 'inherit',
    },
  );

  if (result.error) {
    throw result.error;
  }
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'The local Prisma command failed.',
  );
  process.exitCode = 1;
}
