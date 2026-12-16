import { useEffect, useState } from 'react';

import {
  DIRTY_USAGE_DAYS_KEY,
  readBackendUrl,
  readSyncStatus,
  SYNC_CONNECTION_KEY,
  SYNC_STATE_KEY,
  type SyncStatus,
} from '../sync/state';
import { validateBackendUrl } from '../sync/logic';

const DEFAULT_BACKEND_URL = 'http://localhost:3000';

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Sync action failed.';
}

function getStatusLabel(status: SyncStatus): string {
  if (status.errorCode === 'permission') {
    return 'Permission required';
  }
  if (status.status === 'reconnect-required') {
    return 'Reconnect required';
  }
  return status.status === 'connected' ? 'Connected' : 'Disconnected';
}

function getSyncErrorMessage(code: SyncStatus['errorCode']): string | null {
  switch (code) {
    case 'permission':
      return 'Backend access permission is missing. Reconnect to grant access.';
    case 'network':
      return 'The backend could not be reached. Usage remains saved on this device.';
    case 'rate-limited':
      return 'The backend asked the extension to wait before syncing again.';
    case 'server':
      return 'The backend had a temporary problem. Usage remains saved on this device.';
    case 'bad-request':
      return 'The backend rejected the sync request. Automatic retries are paused.';
    case 'unauthorized':
      return 'The saved device registration is no longer valid. Reconnect to continue.';
    case 'settings-conflict':
      return 'Server and local settings differ. Choose which settings to keep.';
    case 'settings-invalid':
      return 'The server returned invalid settings. Local settings were not changed.';
    case 'none':
      return null;
  }
}

async function sendSyncMessage(
  type: string,
  fields: Record<string, unknown> = {},
): Promise<void> {
  const response: unknown = await chrome.runtime.sendMessage({
    type,
    ...fields,
  });
  if (
    typeof response !== 'object' ||
    response === null ||
    !('ok' in response) ||
    response.ok !== true
  ) {
    const message =
      typeof response === 'object' &&
      response !== null &&
      'error' in response &&
      typeof response.error === 'string'
        ? response.error
        : 'The sync action could not be completed.';
    throw new Error(message);
  }
}

export default function SyncPanel() {
  const [backendUrl, setBackendUrl] = useState(DEFAULT_BACKEND_URL);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [reviewConflict, setReviewConflict] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = (): void => {
      void Promise.all([readSyncStatus(), readBackendUrl()])
        .then(([nextStatus, savedBackendUrl]) => {
          if (active) {
            setStatus(nextStatus);
            if (savedBackendUrl) {
              setBackendUrl(savedBackendUrl);
            }
          }
        })
        .catch((error: unknown) => {
          if (active) {
            setErrorMessage(getErrorMessage(error));
          }
        });
    };
    const onChanged: Parameters<
      typeof chrome.storage.onChanged.addListener
    >[0] = (changes, areaName) => {
      if (
        areaName === 'local' &&
        (changes[SYNC_STATE_KEY] ||
          changes[SYNC_CONNECTION_KEY] ||
          changes[DIRTY_USAGE_DAYS_KEY])
      ) {
        refresh();
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    refresh();
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  async function connect(): Promise<void> {
    setIsBusy(true);
    setErrorMessage(null);
    setMessage(null);
    try {
      const normalizedUrl = validateBackendUrl(backendUrl);
      setBackendUrl(normalizedUrl);
      const granted = await chrome.permissions.request({
        origins: [`${normalizedUrl}/*`],
      });
      if (!granted) {
        setErrorMessage(
          'Backend access was not granted. Sync remains disconnected.',
        );
        return;
      }
      await sendSyncMessage('sync:connect', { backendUrl: normalizedUrl });
      setMessage('Connected. A first sync has started.');
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsBusy(false);
    }
  }

  async function syncNow(): Promise<void> {
    setIsBusy(true);
    setErrorMessage(null);
    setMessage(null);
    try {
      await sendSyncMessage('sync:now');
      setMessage('Sync finished.');
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsBusy(false);
    }
  }

  async function disconnect(): Promise<void> {
    setIsBusy(true);
    setErrorMessage(null);
    setMessage(null);
    try {
      await sendSyncMessage('sync:disconnect');
      setMessage('Disconnected. Local usage and settings were kept.');
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsBusy(false);
    }
  }

  async function resolveConflict(choice: 'server' | 'local' | 'cancel') {
    setIsBusy(true);
    setErrorMessage(null);
    setMessage(null);
    try {
      await sendSyncMessage('sync:settings-decision', { choice });
      setReviewConflict(false);
      if (choice === 'cancel') {
        setMessage('No settings were changed. You can resolve this later.');
      } else {
        setMessage(
          choice === 'server'
            ? 'Server settings applied. Domains without permission remain inactive.'
            : 'Local settings saved to the server.',
        );
      }
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsBusy(false);
    }
  }

  const isConnected =
    status?.status === 'connected' && status.errorCode !== 'permission';
  const conflictIsVisible =
    status?.settingsConflict !== null &&
    status?.settingsConflict !== undefined &&
    (!status.settingsConflictDismissed || reviewConflict);

  return (
    <section className="settings-card sync-card" aria-labelledby="sync-heading">
      <div className="section-heading">
        <div>
          <p className="section-kicker">Optional, private sync</p>
          <h2 id="sync-heading">Sync</h2>
        </div>
        <span
          className="sync-state"
          data-connected={
            status?.status === 'connected' && status.errorCode !== 'permission'
          }
        >
          {status ? getStatusLabel(status) : 'Loading'}
        </span>
      </div>

      <p className="sync-privacy">
        Sync sends tracked domain names, daily seconds per domain, and tracking
        settings. Page URLs and titles are never sent. Data stays local unless
        you connect.
      </p>

      <label className="sync-url" htmlFor="sync-backend-url">
        <span>Backend URL</span>
        <input
          autoComplete="url"
          disabled={isBusy || isConnected}
          id="sync-backend-url"
          onChange={(event) => setBackendUrl(event.target.value)}
          placeholder={DEFAULT_BACKEND_URL}
          type="url"
          value={backendUrl}
        />
      </label>

      <div className="sync-actions">
        {!isConnected ? (
          <button
            className="button button--primary"
            disabled={isBusy || !status}
            onClick={() => void connect()}
            type="button"
          >
            {isBusy
              ? 'Connecting…'
              : status?.status === 'reconnect-required'
                ? 'Reconnect'
                : 'Connect'}
          </button>
        ) : (
          <>
            <button
              className="button button--secondary"
              disabled={isBusy}
              onClick={() => void syncNow()}
              type="button"
            >
              {isBusy ? 'Syncing…' : 'Sync now'}
            </button>
            <button
              className="button button--quiet"
              disabled={isBusy}
              onClick={() => void disconnect()}
              type="button"
            >
              Disconnect
            </button>
          </>
        )}
      </div>

      {status && (
        <dl className="sync-details">
          <div>
            <dt>Last successful sync</dt>
            <dd>
              {status.lastSuccessfulSyncAt
                ? new Date(status.lastSuccessfulSyncAt).toLocaleString()
                : 'Not yet'}
            </dd>
          </div>
          <div>
            <dt>Next scheduled attempt</dt>
            <dd>
              {status.nextScheduledAttemptAt
                ? new Date(status.nextScheduledAttemptAt).toLocaleString()
                : status.status === 'connected'
                  ? 'Within 15 minutes'
                  : 'Not scheduled'}
            </dd>
          </div>
          <div>
            <dt>Pending days</dt>
            <dd>{status.pendingDays}</dd>
          </div>
        </dl>
      )}

      {status && getSyncErrorMessage(status.errorCode) && (
        <p className="feedback feedback--error" role="status">
          {getSyncErrorMessage(status.errorCode)}
        </p>
      )}
      {errorMessage && (
        <p className="feedback feedback--error" role="alert">
          {errorMessage}
        </p>
      )}
      {message && (
        <p className="feedback feedback--success" role="status">
          {message}
        </p>
      )}

      {conflictIsVisible && (
        <div
          className="sync-conflict"
          role="group"
          aria-labelledby="sync-conflict-title"
        >
          <h3 id="sync-conflict-title">Choose which settings to use</h3>
          <p>
            The saved server settings differ from this device. Nothing has been
            changed yet.
          </p>
          <div className="sync-actions">
            <button
              className="button button--secondary"
              disabled={isBusy}
              onClick={() => void resolveConflict('server')}
              type="button"
            >
              Use server settings
            </button>
            <button
              className="button button--secondary"
              disabled={isBusy}
              onClick={() => void resolveConflict('local')}
              type="button"
            >
              Keep local settings
            </button>
            <button
              className="button button--quiet"
              disabled={isBusy}
              onClick={() => void resolveConflict('cancel')}
              type="button"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {status?.settingsConflict &&
        status.settingsConflictDismissed &&
        !reviewConflict && (
          <button
            className="button button--quiet sync-review"
            disabled={isBusy}
            onClick={() => setReviewConflict(true)}
            type="button"
          >
            Review settings conflict
          </button>
        )}
    </section>
  );
}
