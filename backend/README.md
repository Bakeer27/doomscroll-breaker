# Doomscroll Breaker backend

The optional NestJS API stores device-scoped usage totals and settings in PostgreSQL through Prisma. Its runtime configuration and Prisma helper scripts are deliberately restricted to `localhost:5432` and the local `doomscroll` database. E2E tests force the separate local `doomscroll_test` database.

## Local environment

From the repository root in PowerShell:

```powershell
Copy-Item .\backend\.env.example .\backend\.env
```

The example is intentionally local-only:

```dotenv
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/doomscroll
PORT=3000
NODE_ENV=development
ALLOWED_ORIGINS=chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
```

Change the PostgreSQL password if your local role differs. Replace the sample extension ID in `ALLOWED_ORIGINS` with the ID shown at `chrome://extensions`. The app rejects non-local database hosts, ports, and database names at startup. Wildcard CORS origins are rejected.

Create the two local databases if they do not already exist:

```powershell
psql.exe -h localhost -p 5432 -U postgres -d postgres -c "CREATE DATABASE doomscroll;"
psql.exe -h localhost -p 5432 -U postgres -d postgres -c "CREATE DATABASE doomscroll_test;"
```

Then install dependencies at the repository root, migrate/seed the development database, and start the API:

```powershell
npm.cmd install
npm.cmd run prisma:migrate --workspace @doomscroll-breaker/backend
npm.cmd run prisma:seed --workspace @doomscroll-breaker/backend
npm.cmd run start:dev --workspace @doomscroll-breaker/backend
```

The server listens on `127.0.0.1` by default. `PORT` defaults to `3000`; `ALLOWED_ORIGINS` is a comma-separated exact-origin list. The local Prisma wrapper validates `DATABASE_URL` before invoking migrate, seed, or Studio. The e2e runner ignores the development URL and forces `localhost:5432/doomscroll_test` before resetting that test database.

## Authentication

`POST /api/v1/devices/register` creates a device and returns a random token once. Only its SHA-256 hash is stored in the `Device` record. All other API routes except `GET /health` require `Authorization: Bearer <token>`. The guard verifies a fixed-length token digest in constant time and updates `lastSeenAt` no more than once every five minutes. Do not log or commit device tokens.

## Endpoints

The examples assume the server is running on the local default port.

### Health (no token)

```powershell
Invoke-RestMethod -Method Get -Uri 'http://localhost:3000/health'
```

Response:

```json
{ "status": "ok" }
```

The health handler checks the database connection.

### Register a device

```powershell
$registration = Invoke-RestMethod -Method Post -Uri 'http://localhost:3000/api/v1/devices/register'
$deviceId = $registration.deviceId
$token = $registration.token
$headers = @{ Authorization = "Bearer $token" }
$deviceId
```

Response shape (the actual token is returned only once):

```json
{
  "deviceId": "00000000-0000-4000-8000-000000000000",
  "token": "<returned-once>"
}
```

### Sync usage

The body accepts at most 500 entries. `date` is a literal device-local `YYYY-MM-DD` date, `domain` is a normalized hostname, and `seconds` is an integer from 0 through 86400.

```powershell
$usageBody = @{
  entries = @(
    @{ date = '2026-01-15'; domain = 'youtube.com'; seconds = 60 },
    @{ date = '2026-01-15'; domain = 'reddit.com'; seconds = 25 }
  )
} | ConvertTo-Json -Depth 5

Invoke-RestMethod -Method Post `
  -Uri 'http://localhost:3000/api/v1/usage/sync' `
  -Headers $headers -ContentType 'application/json' -Body $usageBody
```

Response:

```json
{ "synced": 2 }
```

Sync is idempotent: rows are unique by device, date, and domain, and a retry stores the greater of the existing and incoming seconds. Re-sending a daily total never adds it a second time or lowers it.

### Read a summary

`days` must be between 1 and 90 and defaults to 7. Missing dates are returned with zero totals. Date keys are used as supplied; the server does not convert them between time zones.

```powershell
Invoke-RestMethod -Method Get `
  -Uri 'http://localhost:3000/api/v1/usage/summary?days=7' `
  -Headers $headers
```

Response shape:

```json
{
  "days": [
    { "date": "2026-01-09", "totalSeconds": 0, "domains": {} },
    {
      "date": "2026-01-15",
      "totalSeconds": 85,
      "domains": { "reddit.com": 25, "youtube.com": 60 }
    }
  ],
  "totalsByDomain": { "reddit.com": 25, "youtube.com": 60 }
}
```

The response contains one day for each date in the requested range; only two are shown above for brevity.

### Get and update settings

Settings are stored as a versioned JSON payload per device. A new device initially receives null values:

```powershell
$currentSettings = Invoke-RestMethod -Method Get `
  -Uri 'http://localhost:3000/api/v1/settings' -Headers $headers
```

Response before the first write:

```json
{ "schemaVersion": null, "payload": null, "updatedAt": null }
```

For an initial write, omit `baseUpdatedAt`. For a subsequent write, send the `updatedAt` value from the version you read:

```powershell
$settingsBody = @{
  schemaVersion = 1
  payload = @{
    sites = @(@{ domain = 'youtube.com'; dailyLimitMinutes = 60 })
    blockDurationMinutes = 10
    continueMode = 'sentence'
  }
}
if ($currentSettings.updatedAt) {
  $settingsBody.baseUpdatedAt = $currentSettings.updatedAt
}
$settingsJson = $settingsBody | ConvertTo-Json -Depth 10

Invoke-RestMethod -Method Put `
  -Uri 'http://localhost:3000/api/v1/settings' `
  -Headers $headers -ContentType 'application/json' -Body $settingsJson
```

A stale `baseUpdatedAt` returns HTTP 409 with the current server copy in `error.current`. The client must resolve the conflict rather than silently overwrite settings.

## Data models

- `Device`: device UUID, unique token hash, creation time, and throttled last-seen time.
- `UsageDaily`: device relation, literal date key, domain, integer seconds, update time; unique by `(deviceId, date, domain)`.
- `Setting`: one versioned JSON settings payload per device and its update time.

Runtime pause/block/unlock state and browser permissions are not stored by the backend.

## Scripts

Run scripts from the repository root with `--workspace @doomscroll-breaker/backend`.

| Script           | Description                                                             |
| ---------------- | ----------------------------------------------------------------------- |
| `start:dev`      | Start NestJS in watch mode.                                             |
| `build`          | Type-check and compile the backend.                                     |
| `lint`           | Lint source, tests, Prisma scripts, and configuration.                  |
| `test`           | Run backend unit tests.                                                 |
| `test:e2e`       | Reset and run e2e tests against only `doomscroll_test`.                 |
| `format`         | Format backend files.                                                   |
| `format:check`   | Check backend formatting.                                               |
| `prisma:migrate` | Apply development migrations to the guarded local database.             |
| `prisma:studio`  | Open Prisma Studio for the guarded local database.                      |
| `prisma:seed`    | Create demo device and seven days of usage; prints its demo token once. |

Example:

```powershell
npm.cmd run test --workspace @doomscroll-breaker/backend
npm.cmd run test:e2e --workspace @doomscroll-breaker/backend
```

The e2e script drops/recreates schema state only in `doomscroll_test`; it cannot inherit a development or remote `DATABASE_URL`.
