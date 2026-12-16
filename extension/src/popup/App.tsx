import { useEffect, useState } from 'react';

import { readBlockingState } from '../blocking/state';
import {
  getDailyUsage,
  getPausedUntil,
  getUnlocksUntil,
  type DailyUsage,
} from '../background/storage';
import {
  DEFAULT_DAILY_LIMIT_MINUTES,
  readSettings,
  TRACKING_SETTINGS_KEY,
  writeSettings,
  type Settings,
} from '../settings/settings';
import { getSevenDayHistory, type HistoryDay } from '../tracking/history';
import { normalizeDomain, resolveTrackedDomain } from '../tracking/domain';
import { TRACKING_MESSAGE_TYPES } from '../tracking/messages';
import { formatSeconds, getLocalDateKey } from '../tracking/time';
import { isTrackingPaused } from '../tracking/pause';
import { getDomainOriginPatterns } from '../permissions/domains';
import { OVERLAY_MESSAGE_TYPES } from '../overlay/messages';
import { shouldDomainBeBlocked } from '../blocking/logic';
import {
  DIRTY_USAGE_DAYS_KEY,
  readSyncStatus,
  SYNC_CONNECTION_KEY,
  SYNC_STATE_KEY,
  type SyncStatus,
} from '../sync/state';

const POPUP_REFRESH_INTERVAL_MS = 30_000;
const POPUP_STORAGE_KEYS = new Set([
  'dailyUsage',
  'unlocksUntil',
  'blockedUntil',
  'pausedUntil',
  TRACKING_SETTINGS_KEY,
]);

interface PopupSnapshot {
  settings: Settings;
  dailyUsage: DailyUsage;
  unlocksUntil: Record<string, number>;
  blockedUntil: Record<string, number>;
  permissions: Record<string, boolean>;
  pausedUntil: number | null;
  history: HistoryDay[];
  currentTabDomain: string | null;
}

interface DomainStatus {
  kind: 'active' | 'unlocked' | 'blocked' | 'inactive';
  label: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getDomainStatus(
  snapshot: PopupSnapshot,
  domain: string,
  now: number,
): DomainStatus {
  if (!snapshot.permissions[domain]) {
    return { kind: 'inactive', label: 'Not active (permission missing)' };
  }

  const blockedUntil = snapshot.blockedUntil[domain];
  // An active block takes precedence over an unlock because blocks cannot be bypassed.
  if (blockedUntil !== undefined && shouldDomainBeBlocked(blockedUntil, now)) {
    const remaining = formatSeconds(Math.ceil((blockedUntil - now) / 1000));
    return { kind: 'blocked', label: `Blocked · ${remaining}` };
  }

  const unlockUntil = snapshot.unlocksUntil[domain];
  if (unlockUntil !== undefined && unlockUntil > now) {
    const remaining = formatSeconds(Math.ceil((unlockUntil - now) / 1000));
    return { kind: 'unlocked', label: `Unlocked · ${remaining}` };
  }

  return { kind: 'active', label: 'Active' };
}

async function getActiveTabDomain(): Promise<string | null> {
  try {
    const [activeTab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!activeTab?.url) {
      return null;
    }

    const parsedUrl = new URL(activeTab.url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return null;
    }

    return normalizeDomain(parsedUrl.hostname);
  } catch {
    return null;
  }
}

async function loadSnapshot(now: number): Promise<PopupSnapshot> {
  const [
    settings,
    dailyUsage,
    unlocksUntil,
    blockingState,
    pausedUntil,
    currentTabDomain,
  ] = await Promise.all([
    readSettings(),
    getDailyUsage(),
    getUnlocksUntil(),
    readBlockingState(),
    getPausedUntil(),
    getActiveTabDomain(),
  ]);
  const permissionEntries = await Promise.all(
    settings.sites.map(
      async (site) =>
        [
          site.domain,
          await chrome.permissions.contains({
            origins: getDomainOriginPatterns(site.domain),
          }),
        ] as const,
    ),
  );
  const permissions = Object.fromEntries(permissionEntries);

  return {
    settings,
    dailyUsage,
    unlocksUntil,
    blockedUntil: blockingState.blockedUntil,
    permissions,
    pausedUntil,
    history: getSevenDayHistory(dailyUsage, now),
    currentTabDomain,
  };
}

function getHistoryDateLabel(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

export default function App() {
  const [snapshot, setSnapshot] = useState<PopupSnapshot | null>(null);
  const [now, setNow] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isPauseBusy, setIsPauseBusy] = useState(false);
  const [isQuickActionBusy, setIsQuickActionBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);

  useEffect(() => {
    let isMounted = true;

    async function refresh(shouldReconcile = false): Promise<void> {
      if (shouldReconcile) {
        try {
          await chrome.runtime.sendMessage({
            type: TRACKING_MESSAGE_TYPES.reconcile,
          });
        } catch {
          // Proceed with stored state if background reconciliation fails.
        }
      }

      const currentTime = Date.now();
      try {
        const nextSnapshot = await loadSnapshot(currentTime);
        if (isMounted) {
          setSnapshot(nextSnapshot);
          setErrorMessage(null);
          setNow(currentTime);
        }
      } catch (error) {
        if (isMounted) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : 'Could not load usage data. Please try again.',
          );
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    const handleStorageChange: Parameters<
      typeof chrome.storage.onChanged.addListener
    >[0] = (changes, areaName) => {
      if (
        areaName === 'local' &&
        Object.keys(changes).some((key) => POPUP_STORAGE_KEYS.has(key))
      ) {
        void refresh();
      }
    };
    const handlePermissionChange = (): void => {
      void refresh();
    };

    chrome.storage.onChanged.addListener(handleStorageChange);
    chrome.permissions.onAdded.addListener(handlePermissionChange);
    chrome.permissions.onRemoved.addListener(handlePermissionChange);
    const refreshInterval = window.setInterval(
      () => void refresh(),
      POPUP_REFRESH_INTERVAL_MS,
    );
    // Deadlines expire without storage writes, so keep countdowns and status chips current.
    const clockInterval = window.setInterval(() => setNow(Date.now()), 1000);
    void refresh(true);

    return () => {
      isMounted = false;
      chrome.storage.onChanged.removeListener(handleStorageChange);
      chrome.permissions.onAdded.removeListener(handlePermissionChange);
      chrome.permissions.onRemoved.removeListener(handlePermissionChange);
      window.clearInterval(refreshInterval);
      window.clearInterval(clockInterval);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const refreshSyncStatus = (): void => {
      void readSyncStatus()
        .then((nextStatus) => {
          if (active) {
            setSyncStatus(nextStatus);
          }
        })
        .catch(() => {
          if (active) {
            setSyncStatus(null);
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
        refreshSyncStatus();
      }
    };

    chrome.storage.onChanged.addListener(onChanged);
    refreshSyncStatus();
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  async function openSettings(): Promise<void> {
    setSettingsError(null);
    try {
      await chrome.runtime.openOptionsPage();
    } catch (error) {
      setSettingsError(
        error instanceof Error
          ? error.message
          : 'Could not open settings. Please try again.',
      );
    }
  }

  async function toggleTrackingPause(): Promise<void> {
    if (!snapshot) {
      return;
    }

    setIsPauseBusy(true);
    setErrorMessage(null);
    const isPaused = isTrackingPaused(snapshot.pausedUntil, now);
    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: isPaused
          ? TRACKING_MESSAGE_TYPES.resume
          : TRACKING_MESSAGE_TYPES.pause,
      });
      if (!isRecord(response)) {
        throw new Error('The extension returned an invalid pause response.');
      }
      if (typeof response.error === 'string') {
        throw new Error(response.error);
      }
      const updatedPauseUntil = response.pausedUntil;
      if (updatedPauseUntil !== null && typeof updatedPauseUntil !== 'number') {
        throw new Error('The extension returned an invalid pause response.');
      }

      setSnapshot((current) =>
        current
          ? {
              ...current,
              pausedUntil: updatedPauseUntil,
            }
          : current,
      );
      setNow(Date.now());
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Could not update the tracking pause.',
      );
    } finally {
      setIsPauseBusy(false);
    }
  }

  async function refreshSnapshotNow(): Promise<void> {
    const currentTime = Date.now();
    const nextSnapshot = await loadSnapshot(currentTime);
    setSnapshot(nextSnapshot);
    setNow(currentTime);
  }

  async function trackCurrentSite(domain: string): Promise<void> {
    setIsQuickActionBusy(true);
    setErrorMessage(null);
    try {
      const granted = await chrome.permissions.request({
        origins: getDomainOriginPatterns(domain),
      });
      if (!granted) {
        setErrorMessage(`Site access was not granted for ${domain}.`);
        return;
      }

      const currentSettings = await readSettings();
      if (!currentSettings.sites.some((site) => site.domain === domain)) {
        await writeSettings({
          ...currentSettings,
          sites: [
            ...currentSettings.sites,
            { domain, dailyLimitMinutes: DEFAULT_DAILY_LIMIT_MINUTES },
          ],
        });
      }
      await refreshSnapshotNow();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : `Could not start tracking ${domain}.`,
      );
    } finally {
      setIsQuickActionBusy(false);
    }
  }

  async function enableTrackedSite(domain: string): Promise<void> {
    setIsQuickActionBusy(true);
    setErrorMessage(null);
    try {
      const granted = await chrome.permissions.request({
        origins: getDomainOriginPatterns(domain),
      });
      if (!granted) {
        setErrorMessage(`Site access was not granted for ${domain}.`);
        return;
      }
      await refreshSnapshotNow();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : `Could not enable access for ${domain}.`,
      );
    } finally {
      setIsQuickActionBusy(false);
    }
  }

  async function blockTrackedSite(domain: string): Promise<void> {
    setIsQuickActionBusy(true);
    setErrorMessage(null);
    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: OVERLAY_MESSAGE_TYPES.block,
        domain,
      });
      if (!isRecord(response)) {
        throw new Error('The extension returned an invalid block response.');
      }
      if (typeof response.error === 'string') {
        throw new Error(response.error);
      }
      if (response.ok !== true) {
        throw new Error(`Could not block ${domain}.`);
      }
      await refreshSnapshotNow();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : `Could not block ${domain}.`,
      );
    } finally {
      setIsQuickActionBusy(false);
    }
  }

  if (isLoading && !snapshot) {
    return (
      <main className="popup" aria-busy="true">
        <p className="popup__loading" role="status">
          Loading your usage…
        </p>
      </main>
    );
  }

  if (!snapshot) {
    return (
      <main className="popup">
        <p className="popup__error" role="alert">
          {errorMessage ?? 'Usage data is unavailable.'}
        </p>
        <button
          className="popup__settings"
          onClick={() => window.location.reload()}
          type="button"
        >
          Retry
        </button>
      </main>
    );
  }

  const todayKey = getLocalDateKey(now);
  const todayUsage = snapshot.dailyUsage[todayKey] ?? {};
  const isPaused = isTrackingPaused(snapshot.pausedUntil, now);
  const pauseRemaining =
    isPaused && snapshot.pausedUntil !== null
      ? formatSeconds(Math.ceil((snapshot.pausedUntil - now) / 1000))
      : null;
  const historyMaximum = Math.max(
    1,
    ...snapshot.history.map((day) => day.totalSeconds),
  );
  const hasHistory = snapshot.history.some((day) => day.totalSeconds > 0);
  const allSitesInactive =
    snapshot.settings.sites.length > 0 &&
    snapshot.settings.sites.every((site) => !snapshot.permissions[site.domain]);
  const matchedCurrentDomain = snapshot.currentTabDomain
    ? resolveTrackedDomain(
        snapshot.currentTabDomain,
        snapshot.settings.sites.map((site) => site.domain),
      )
    : null;
  const isCurrentSitePermissioned = matchedCurrentDomain
    ? Boolean(snapshot.permissions[matchedCurrentDomain])
    : false;
  const isCurrentSiteBlocked = matchedCurrentDomain
    ? shouldDomainBeBlocked(snapshot.blockedUntil[matchedCurrentDomain], now)
    : false;
  const showCurrentSiteCard =
    snapshot.currentTabDomain !== null &&
    (!matchedCurrentDomain ||
      !isCurrentSitePermissioned ||
      !isCurrentSiteBlocked);

  return (
    <main className="popup">
      <header className="popup__header">
        <div className="popup__mark" aria-hidden="true">
          d
        </div>
        <div>
          <p className="popup__eyebrow">A little more intention</p>
          <h1>Doomscroll Breaker</h1>
        </div>
      </header>

      <section className="pause-card" aria-label="Tracking pause">
        <div>
          <p className="pause-card__title">
            {isPaused ? 'Tracking is paused' : 'Tracking is on'}
          </p>
          {isPaused && (
            <p className="pause-card__countdown" role="timer">
              Resumes in {pauseRemaining}
            </p>
          )}
        </div>
        <button
          aria-pressed={isPaused}
          className="pause-card__button"
          disabled={isPauseBusy}
          onClick={() => void toggleTrackingPause()}
          type="button"
        >
          {isPaused ? 'Resume tracking' : 'Pause tracking for 1 hour'}
        </button>
      </section>

      {showCurrentSiteCard && snapshot.currentTabDomain && (
        <section className="current-site-card" aria-label="Current site">
          <div>
            <p className="current-site-card__eyebrow">Current tab</p>
            <p className="current-site-card__domain">
              {matchedCurrentDomain ?? snapshot.currentTabDomain}
            </p>
          </div>
          {!matchedCurrentDomain ? (
            <button
              className="current-site-card__button"
              disabled={isQuickActionBusy}
              onClick={() =>
                void trackCurrentSite(snapshot.currentTabDomain as string)
              }
              type="button"
            >
              Track {snapshot.currentTabDomain}
            </button>
          ) : !isCurrentSitePermissioned ? (
            <button
              className="current-site-card__button"
              disabled={isQuickActionBusy}
              onClick={() => void enableTrackedSite(matchedCurrentDomain)}
              type="button"
            >
              Enable {matchedCurrentDomain}
            </button>
          ) : (
            <button
              className="current-site-card__button current-site-card__button--secondary"
              disabled={isQuickActionBusy}
              onClick={() => void blockTrackedSite(matchedCurrentDomain)}
              type="button"
            >
              Block for {snapshot.settings.blockDurationMinutes}m
            </button>
          )}
        </section>
      )}

      {allSitesInactive && (
        <p className="onboarding-hint" role="note">
          Site access is not active yet. Enable the current site above or open
          settings and save to grant permissions.
        </p>
      )}

      {errorMessage && (
        <p className="popup__error" role="alert">
          {errorMessage}
        </p>
      )}

      <section className="popup-section" aria-labelledby="today-heading">
        <div className="section-heading">
          <div>
            <p className="section-heading__eyebrow">Today</p>
            <h2 id="today-heading">Your focus list</h2>
          </div>
          <span className="section-heading__date">{todayKey}</span>
        </div>

        {snapshot.settings.sites.length === 0 ? (
          <p className="empty-state">
            No tracked domains yet. Add a site in settings to start tracking.
          </p>
        ) : (
          <ul className="domain-list">
            {snapshot.settings.sites.map((site) => {
              const secondsUsed = todayUsage[site.domain] ?? 0;
              const limitSeconds = site.dailyLimitMinutes * 60;
              const usageRatio = secondsUsed / limitSeconds;
              const percentage = Math.min(100, Math.round(usageRatio * 100));
              const level =
                usageRatio >= 1 ? 'full' : usageRatio >= 0.75 ? 'near' : 'safe';
              const status = getDomainStatus(snapshot, site.domain, now);

              return (
                <li className="domain-row" key={site.domain}>
                  <div className="domain-row__top">
                    <span className="domain-row__name">{site.domain}</span>
                    <span
                      className="status-chip"
                      data-status={status.kind}
                      aria-label={`${site.domain}: ${status.label}`}
                    >
                      {status.label}
                    </span>
                  </div>
                  <div className="domain-row__usage">
                    <span>
                      {formatSeconds(secondsUsed)} /{' '}
                      {formatSeconds(limitSeconds)}
                    </span>
                    <span>{percentage}%</span>
                  </div>
                  <div
                    aria-label={`${site.domain} daily usage`}
                    aria-valuemax={limitSeconds}
                    aria-valuemin={0}
                    aria-valuenow={Math.min(secondsUsed, limitSeconds)}
                    aria-valuetext={`${formatSeconds(secondsUsed)} of ${formatSeconds(limitSeconds)}`}
                    className="usage-progress"
                    role="progressbar"
                  >
                    <span
                      className="usage-progress__fill"
                      data-level={level}
                      style={{ width: `${percentage}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {snapshot.settings.sites.length > 0 &&
          snapshot.settings.sites.every(
            (site) => (todayUsage[site.domain] ?? 0) === 0,
          ) && (
            <p className="empty-state empty-state--compact">
              No usage recorded today yet.
            </p>
          )}
      </section>

      <section className="popup-section" aria-labelledby="history-heading">
        <div className="section-heading">
          <div>
            <p className="section-heading__eyebrow">Recent days</p>
            <h2 id="history-heading">7-day history</h2>
          </div>
        </div>

        {!hasHistory && (
          <p className="empty-state empty-state--compact">
            No usage recorded in the last 7 days.
          </p>
        )}
        <div className="history-list">
          {snapshot.history.map((day) => (
            <details className="history-day" key={day.date}>
              <summary>
                <span className="history-day__date">
                  {getHistoryDateLabel(day.date)}
                </span>
                <span className="history-day__total">
                  {formatSeconds(day.totalSeconds)}
                </span>
                <span aria-hidden="true" className="history-day__bar">
                  <span
                    style={{
                      width: `${(day.totalSeconds / historyMaximum) * 100}%`,
                    }}
                  />
                </span>
              </summary>
              {Object.keys(day.domains).length > 0 ? (
                <ul className="history-day__breakdown">
                  {Object.entries(day.domains)
                    .sort(([left], [right]) => left.localeCompare(right))
                    .map(([domain, seconds]) => (
                      <li key={domain}>
                        <span>{domain}</span>
                        <span>{formatSeconds(seconds)}</span>
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="history-day__empty">No tracked usage.</p>
              )}
            </details>
          ))}
        </div>
      </section>

      <footer className="popup__footer">
        <span className="status-dot" aria-hidden="true" />
        <span>Stored on this device</span>
        <button
          className="popup__settings"
          onClick={() => void openSettings()}
          type="button"
        >
          Open settings
        </button>
      </footer>
      <button
        className="sync-status-line"
        onClick={() => void openSettings()}
        type="button"
      >
        <span>
          Sync:{' '}
          {syncStatus?.status === 'reconnect-required'
            ? 'Reconnect required'
            : syncStatus?.status === 'connected'
              ? syncStatus.errorCode === 'none'
                ? `Connected · ${syncStatus.pendingDays} pending days`
                : 'Needs attention'
              : 'Disconnected'}
        </span>
        <span aria-hidden="true">Open settings →</span>
      </button>
      {settingsError && (
        <p className="popup__error" role="alert">
          {settingsError}
        </p>
      )}
    </main>
  );
}
