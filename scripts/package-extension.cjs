const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const rootDirectory = path.resolve(__dirname, '..');
const extensionDirectory = path.join(rootDirectory, 'extension');
const extensionPackage = require(path.join(extensionDirectory, 'package.json'));
const buildDirectory = path.join(extensionDirectory, 'dist');
const releaseDirectory = path.join(rootDirectory, 'release');
const safeVersion = String(extensionPackage.version).replace(
  /[^A-Za-z0-9._-]/gu,
  '-',
);
const archivePath = path.join(
  releaseDirectory,
  `Doomscroll-Breaker-v${safeVersion}.zip`,
);

if (!fs.existsSync(path.join(buildDirectory, 'manifest.json'))) {
  throw new Error('Build the extension before packaging it.');
}

fs.mkdirSync(releaseDirectory, { recursive: true });

let result;
if (process.platform === 'win32') {
  const escapePowerShellString = (value) => value.replace(/'/gu, "''");
  const command =
    `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; ` +
    `Compress-Archive -Path '${escapePowerShellString(path.join(buildDirectory, '*'))}' ` +
    `-DestinationPath '${escapePowerShellString(archivePath)}' -Force`;
  const encodedCommand = Buffer.from(command, 'utf16le').toString('base64');
  result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand],
    { stdio: 'inherit' },
  );
} else {
  fs.rmSync(archivePath, { force: true });
  result = spawnSync('zip', ['-r', archivePath, '.'], {
    cwd: buildDirectory,
    stdio: 'inherit',
  });
}

if (result.error) {
  throw result.error;
}
if (result.status !== 0) {
  process.exitCode = result.status ?? 1;
} else {
  console.log(`Created ${path.relative(rootDirectory, archivePath)}`);
}
