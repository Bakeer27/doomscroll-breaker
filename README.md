# Doomscroll Breaker

Doomscroll Breaker is a Chrome Manifest V3 extension that helps you take intentional breaks from selected sites. It tracks active browsing time, shows a calm limit overlay, and can block a site for a chosen duration. An optional local NestJS backend syncs daily usage and settings.

## Features

- Track active time on domains you select, with per-domain daily limits.
- Choose a sentence-based continuation or hard-block mode.
- In hard-block mode, reaching the limit blocks the site until the next local midnight; sentence-mode manual blocks retain the configured duration.
- Show a Shadow DOM overlay with usage, an unlock sentence, and close/block actions.
- Redirect blocked top-level navigations to a local countdown page.
- View today's usage and seven days of local history in the popup.
- Pause tracking for an hour without bypassing active blocks.
- Optionally sync daily totals and tracking settings to your own backend.

## Architecture

The extension's service worker uses Chrome alarms to evaluate the active tab, focused window, and idle state. It credits only the active tracked domain, counts multiple tabs on the same domain once, stores whole seconds by the browser's local date, and splits intervals that cross local midnight. A short-lived tracking checkpoint is kept in `chrome.storage.session`; it is reconciled when the worker wakes.

The content script is registered dynamically for domains you choose and have granted permission for. It checks the current site's limit and creates a Shadow DOM overlay so page styles cannot alter it. The React popup displays today's usage, pause controls, seven-day history, and sync status. The React options page edits tracked domains, limits, block duration/mode, site permissions, and optional sync settings. A local `blocked.html` page shows the block countdown and validates the URL before returning to the site.

`chrome.storage.local` holds versioned tracking settings, daily integer-second usage, block and unlock deadlines, pause state, and optional sync credentials/status/dirty-day metadata. Usage and dirty-day metadata older than the 30-day retention window are pruned. The backend is optional: NestJS exposes versioned REST endpoints and Prisma stores `Device`, `UsageDaily`, and `Setting` records in PostgreSQL. Device tokens are returned once and stored server-side only as SHA-256 hashes.

## Prerequisites

- Node.js 22.12 or newer and npm 10 or newer. The project was also verified with Node.js 26.13.0 and npm 11.20.0.
- PostgreSQL 16 or newer, running locally on port 5432. The backend intentionally accepts only `localhost` and the `doomscroll` / `doomscroll_test` databases.
- A current Chrome release with Manifest V3 support.

## Windows setup

Run commands from the repository root in PowerShell. Use `npm.cmd` if PowerShell blocks the `npm.ps1` shim.

1. Install workspace dependencies:

   ```powershell
   npm.cmd install
   ```

2. Build the extension:

   ```powershell
   npm.cmd run build --workspace @doomscroll-breaker/extension
   ```

3. In Chrome, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `extension\dist` (not the repository root or `extension\src`).

4. Configure the local backend environment:

   ```powershell
   Copy-Item .\backend\.env.example .\backend\.env
   ```

   Edit `backend\.env` if your local PostgreSQL password differs. After loading the extension, replace the example ID in `ALLOWED_ORIGINS` with the extension ID shown by `chrome://extensions`.

5. Create both local databases. If `psql.exe` is not on `PATH`, run it from your PostgreSQL `bin` directory:

   ```powershell
   psql.exe -h localhost -p 5432 -U postgres -d postgres -c "CREATE DATABASE doomscroll;"
   psql.exe -h localhost -p 5432 -U postgres -d postgres -c "CREATE DATABASE doomscroll_test;"
   ```

   These commands assume the local PostgreSQL role is `postgres`; enter its password if prompted. Do not point `.env` at a remote server.

6. Apply the local migration, seed demo data, and start the backend:

   ```powershell
   npm.cmd run prisma:migrate --workspace @doomscroll-breaker/backend
   npm.cmd run prisma:seed --workspace @doomscroll-breaker/backend
   npm.cmd run start:dev --workspace @doomscroll-breaker/backend
   ```

   The Prisma helper refuses any migration/studio/seed database other than `localhost:5432/doomscroll`. The e2e runner independently forces `localhost:5432/doomscroll_test`.

## npm scripts

### Root

| Script                          | Description                                                              |
| ------------------------------- | ------------------------------------------------------------------------ |
| `npm.cmd run build`             | Build the extension and backend.                                         |
| `npm.cmd test`                  | Run extension and backend unit tests.                                    |
| `npm.cmd run test:e2e`          | Run backend e2e tests against the local `doomscroll_test` database only. |
| `npm.cmd run lint`              | Lint both workspaces.                                                    |
| `npm.cmd run typecheck`         | Type-check the extension.                                                |
| `npm.cmd run format`            | Format both workspaces.                                                  |
| `npm.cmd run format:check`      | Check formatting in both workspaces.                                     |
| `npm.cmd run package:extension` | Zip the built extension into the ignored `release` folder.               |

### Extension workspace

Run with `npm.cmd run <script> --workspace @doomscroll-breaker/extension`.

| Script         | Description                                                   |
| -------------- | ------------------------------------------------------------- |
| `dev`          | Start the Vite development server.                            |
| `build`        | Type-check and build the Chrome extension and content script. |
| `typecheck`    | Run the extension TypeScript check.                           |
| `lint`         | Lint extension source and configuration.                      |
| `test`         | Run extension unit tests.                                     |
| `format`       | Format extension files.                                       |
| `format:check` | Check extension formatting.                                   |

### Backend workspace

Run with `npm.cmd run <script> --workspace @doomscroll-breaker/backend`.

| Script           | Description                                                               |
| ---------------- | ------------------------------------------------------------------------- |
| `start:dev`      | Start the NestJS server in watch mode.                                    |
| `build`          | Type-check and build the backend.                                         |
| `lint`           | Lint backend source, tests, Prisma scripts, and configuration.            |
| `test`           | Run backend unit tests.                                                   |
| `test:e2e`       | Reset and test only the local `doomscroll_test` database.                 |
| `format`         | Format backend files.                                                     |
| `format:check`   | Check backend formatting.                                                 |
| `prisma:migrate` | Apply development migrations to the guarded local `doomscroll` database.  |
| `prisma:studio`  | Open Prisma Studio for the guarded local `doomscroll` database.           |
| `prisma:seed`    | Seed the guarded local `doomscroll` database and print a demo token once. |

## Manual test checklist

1. In Options, add a domain such as `youtube.com`, grant its requested site permission, set a one-minute daily limit, and select sentence mode.
2. Keep the site in the foreground with Chrome active and use it for one minute. Confirm the calm overlay appears and reports usage.
3. Type a sentence of at least 20 characters to unlock five minutes, or choose **Block for 10 minutes** and confirm the blocked page countdown and automatic return.
4. Switch to hard-block mode and repeat the one-minute limit check. Confirm the countdown shows hours and minutes, the site stays blocked until local midnight, and it opens after the daily reset.
5. Open the popup to check today's progress and expand the seven-day history. Pause tracking and verify usage stops increasing while any active block remains enforced.
6. If testing sync, start the local backend, connect from Options, choose how settings should be handled, then use **Sync now**.

Run the automated checks from the repository root:

```powershell
npm.cmd run build
npm.cmd run lint
npm.cmd run format:check
npm.cmd test
npm.cmd run test:e2e
```

The e2e command resets only `doomscroll_test`; it does not use the development database.

## Chrome permissions

| Permission                             | Why it is needed                                                                                                                                                                                                                        |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                              | Persist local settings, usage, pause/block state, and opt-in sync state.                                                                                                                                                                |
| `alarms`                               | Wake the service worker for tracking, expiry, pruning, and sync work.                                                                                                                                                                   |
| `idle`                                 | Avoid counting while the user is idle or locked.                                                                                                                                                                                        |
| `tabs`                                 | Identify the active tab/domain and redirect or close relevant tabs.                                                                                                                                                                     |
| `scripting`                            | Register and inject the overlay content script only for permitted tracked domains.                                                                                                                                                      |
| `declarativeNetRequest`                | Redirect blocked main-frame navigations to the local blocked page.                                                                                                                                                                      |
| Optional host access: HTTP/HTTPS sites | Lets the user grant access only to selected tracked domains, including their subdomains. The manifest declares optional patterns so arbitrary user-selected sites can be supported; runtime requests are scoped to the selected domain. |
| Optional host access: backend origin   | Requested from the Connect button for the user-configured backend origin. HTTP is accepted only for localhost/127.0.0.1.                                                                                                                |

There are no static content-script matches for user sites. `blocked.html` is web-accessible only so the dynamic redirect can load it from a blocked navigation.

## Privacy

Settings, tracked-domain usage totals, block/unlock/pause deadlines, and sync metadata are stored locally in the Chrome profile. The optional backend sync sends domain names, daily seconds per domain, and tracking settings (tracked domains, limits, block duration, and continuation mode). It never sends page URLs, titles, page content, or browsing history paths.

When connected, the device token is stored in `chrome.storage.local` and sent only as a Bearer credential to the configured backend. It is not shown in the UI or included in sync status. Disconnect in Options removes the token and sync state but keeps local settings and usage. The extension makes no analytics or third-party network calls.

## Troubleshooting

- **“Expected a JavaScript-or-Wasm module script” / blocked MIME type:** load the built `extension\dist` folder in Chrome, not `extension`, `extension\src`, or the Vite development server.
- **Service worker is inactive:** MV3 workers are expected to sleep when idle. Open `chrome://extensions`, use the extension's **Service worker** link to inspect errors, and reload the extension after rebuilding. Chrome alarms wake the worker when work is due.
- **Overlay does not appear:** confirm the tracked domain has site permission in Options. After granting permission to a tab that was already open, reload that tab.
- **Backend CORS error:** set `ALLOWED_ORIGINS` to the exact `chrome-extension://<extension-id>` origin from `chrome://extensions`, then restart the backend.
- **Port 3000 is in use:** set `PORT` in `backend\.env` to an available local port and enter the matching `http://localhost:<port>` URL in Options.
- **PowerShell says scripts are disabled:** use `npm.cmd` instead of `npm`; this does not require changing the machine's execution policy.

## Known limitations

- Tracking is per Chrome profile and local calendar date; it is not system-wide or cross-device.
- The optional backend stores usage per device. It does not merge separate devices into one profile or download remote usage into the popup.
- A host is metered, overlaid, or blocked only after the user grants its optional site permission.
- The backend intentionally runs only against the approved local databases; remote deployment is not supported by this configuration.
- If Chrome is closed or the computer sleeps, that time is not credited as active browsing time.
