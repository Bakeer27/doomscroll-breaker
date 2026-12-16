import { useEffect, useRef, useState, type FormEvent } from 'react';

import {
  DEFAULT_DAILY_LIMIT_MINUTES,
  DEFAULT_SETTINGS,
  readSettings,
  TRACKING_SETTINGS_KEY,
  writeSettings,
  type Settings,
  type TrackedSite,
} from '../settings/settings';
import { getDomainOriginPatterns } from '../permissions/domains';
import { normalizeDomain } from '../tracking/domain';
import SyncPanel from './SyncPanel';

function getErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'Something went wrong while saving settings.';
}

async function readPermissionStatuses(
  sites: readonly TrackedSite[],
): Promise<Record<string, boolean>> {
  const statuses: Record<string, boolean> = {};

  for (const site of sites) {
    statuses[site.domain] = await chrome.permissions.contains({
      origins: getDomainOriginPatterns(site.domain),
    });
  }

  return statuses;
}

function buildLimitInputs(
  sites: readonly TrackedSite[],
): Record<string, string> {
  return Object.fromEntries(
    sites.map((site) => [site.domain, String(site.dailyLimitMinutes)]),
  );
}

function areSettingsDraftEqual(
  draft: Settings,
  limitInputs: Readonly<Record<string, string>>,
  blockDurationInput: string,
  saved: Settings,
): boolean {
  if (
    draft.continueMode !== saved.continueMode ||
    blockDurationInput.trim() !== String(saved.blockDurationMinutes) ||
    draft.sites.length !== saved.sites.length
  ) {
    return false;
  }

  return draft.sites.every((site, index) => {
    const savedSite = saved.sites[index];
    if (!savedSite || site.domain !== savedSite.domain) {
      return false;
    }
    const rawLimit = (
      limitInputs[site.domain] ?? String(site.dailyLimitMinutes)
    ).trim();
    return rawLimit === String(savedSite.dailyLimitMinutes);
  });
}

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [savedSettings, setSavedSettings] = useState<Settings | null>(null);
  const [limitInputs, setLimitInputs] = useState<Record<string, string>>({});
  const [blockDurationInput, setBlockDurationInput] = useState('');
  const savedSettingsRef = useRef<Settings | null>(null);
  const hasUnsavedChangesRef = useRef(false);
  const [permissionStatus, setPermissionStatus] = useState<
    Record<string, boolean>
  >({});
  const [domainInput, setDomainInput] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [externalUpdateNotice, setExternalUpdateNotice] = useState<
    string | null
  >(null);
  const [isSaving, setIsSaving] = useState(false);

  const hasUnsavedChanges =
    settings !== null &&
    savedSettings !== null &&
    !areSettingsDraftEqual(
      settings,
      limitInputs,
      blockDurationInput,
      savedSettings,
    );

  useEffect(() => {
    hasUnsavedChangesRef.current = hasUnsavedChanges;
  }, [hasUnsavedChanges]);

  function applyLoadedSettings(
    loadedSettings: Settings,
    permissions: Record<string, boolean>,
  ): void {
    setSettings(loadedSettings);
    setSavedSettings(loadedSettings);
    setLimitInputs(buildLimitInputs(loadedSettings.sites));
    setBlockDurationInput(String(loadedSettings.blockDurationMinutes));
    savedSettingsRef.current = loadedSettings;
    setPermissionStatus(permissions);
    setExternalUpdateNotice(null);
  }

  useEffect(() => {
    let isMounted = true;

    void readSettings()
      .then(async (loadedSettings) => ({
        settings: loadedSettings,
        permissions: await readPermissionStatuses(loadedSettings.sites),
      }))
      .then(({ settings: loadedSettings, permissions }) => {
        if (isMounted) {
          applyLoadedSettings(loadedSettings, permissions);
        }
      })
      .catch((error: unknown) => {
        if (isMounted) {
          setErrorMessage(getErrorMessage(error));
        }
      });

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (!hasUnsavedChanges) {
      return;
    }

    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [hasUnsavedChanges]);

  useEffect(() => {
    if (!settings) {
      return;
    }

    const refreshPermissions = (): void => {
      void readPermissionStatuses(settings.sites)
        .then(setPermissionStatus)
        .catch((error: unknown) => setErrorMessage(getErrorMessage(error)));
    };

    chrome.permissions.onAdded.addListener(refreshPermissions);
    chrome.permissions.onRemoved.addListener(refreshPermissions);

    return () => {
      chrome.permissions.onAdded.removeListener(refreshPermissions);
      chrome.permissions.onRemoved.removeListener(refreshPermissions);
    };
  }, [settings]);

  useEffect(() => {
    let active = true;
    const onChanged: Parameters<
      typeof chrome.storage.onChanged.addListener
    >[0] = (changes, areaName) => {
      if (areaName !== 'local' || !changes[TRACKING_SETTINGS_KEY]) {
        return;
      }

      void readSettings()
        .then(async (nextSettings) => ({
          settings: nextSettings,
          permissions: await readPermissionStatuses(nextSettings.sites),
        }))
        .then(({ settings: nextSettings, permissions }) => {
          if (!active) {
            return;
          }
          if (hasUnsavedChangesRef.current) {
            savedSettingsRef.current = nextSettings;
            setSavedSettings(nextSettings);
            setPermissionStatus(permissions);
            setExternalUpdateNotice(
              'Settings were updated in another view while you have unsaved edits.',
            );
            return;
          }
          applyLoadedSettings(nextSettings, permissions);
        })
        .catch((error: unknown) => {
          if (active) {
            setErrorMessage(getErrorMessage(error));
          }
        });
    };

    chrome.storage.onChanged.addListener(onChanged);
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  function addDomain(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    if (!settings) {
      return;
    }

    const domain = normalizeDomain(domainInput);
    if (!domain) {
      setErrorMessage('Enter a valid domain, such as youtube.com.');
      return;
    }

    if (settings.sites.some((site) => site.domain === domain)) {
      setErrorMessage(`"${domain}" is already being tracked.`);
      return;
    }

    setSettings({
      ...settings,
      sites: [
        ...settings.sites,
        { domain, dailyLimitMinutes: DEFAULT_DAILY_LIMIT_MINUTES },
      ],
    });
    setLimitInputs((current) => ({
      ...current,
      [domain]: String(DEFAULT_DAILY_LIMIT_MINUTES),
    }));
    setDomainInput('');
  }

  function updateSiteLimit(domain: string, value: string): void {
    setErrorMessage(null);
    setStatusMessage(null);
    setLimitInputs((current) => ({ ...current, [domain]: value }));

    const trimmed = value.trim();
    if (!/^\d+$/u.test(trimmed)) {
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1440) {
      return;
    }

    setSettings((current) =>
      current
        ? {
            ...current,
            sites: current.sites.map((site) =>
              site.domain === domain
                ? { ...site, dailyLimitMinutes: parsed }
                : site,
            ),
          }
        : current,
    );
  }

  function updateBlockDuration(value: string): void {
    setErrorMessage(null);
    setStatusMessage(null);
    setBlockDurationInput(value);

    const trimmed = value.trim();
    if (!/^\d+$/u.test(trimmed)) {
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return;
    }

    setSettings((current) =>
      current ? { ...current, blockDurationMinutes: parsed } : current,
    );
  }

  function removeDomain(domain: string): void {
    setErrorMessage(null);
    setStatusMessage(null);
    setSettings((current) =>
      current
        ? {
            ...current,
            sites: current.sites.filter((site) => site.domain !== domain),
          }
        : current,
    );
    setLimitInputs((current) => {
      const next = { ...current };
      delete next[domain];
      return next;
    });
  }

  async function reloadLatestSettings(): Promise<void> {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const latest = await readSettings();
      const permissions = await readPermissionStatuses(latest.sites);
      applyLoadedSettings(latest, permissions);
      setStatusMessage('Reloaded the latest saved settings.');
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    }
  }

  async function persistSettings(
    nextSettings: Settings,
    successMessage: string,
    permissionRequest?: Promise<boolean>,
  ): Promise<void> {
    setIsSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      let requestSucceeded = true;
      if (permissionRequest) {
        try {
          requestSucceeded = await permissionRequest;
        } catch (error) {
          requestSucceeded = false;
          console.error('Could not request tracked-site permissions.', error);
        }
      }

      const savedSettings = await writeSettings(nextSettings);
      const savedDomains = new Set(
        (savedSettingsRef.current?.sites ?? []).map((site) => site.domain),
      );
      const nextDomains = new Set(
        savedSettings.sites.map((site) => site.domain),
      );

      for (const removedDomain of savedDomains) {
        if (nextDomains.has(removedDomain)) {
          continue;
        }

        const permissionIsSharedWithTrackedDomain = Array.from(
          nextDomains,
        ).some(
          (trackedDomain) =>
            removedDomain.endsWith(`.${trackedDomain}`) ||
            trackedDomain.endsWith(`.${removedDomain}`),
        );
        if (permissionIsSharedWithTrackedDomain) {
          continue;
        }

        const origins = getDomainOriginPatterns(removedDomain);
        const permissionWasGranted = await chrome.permissions.contains({
          origins,
        });
        if (permissionWasGranted) {
          const permissionWasRemoved = await chrome.permissions.remove({
            origins,
          });
          if (!permissionWasRemoved) {
            throw new Error(
              `Could not remove unused access to ${removedDomain}.`,
            );
          }
        }
      }

      savedSettingsRef.current = savedSettings;
      const permissions = await readPermissionStatuses(savedSettings.sites);
      applyLoadedSettings(savedSettings, permissions);

      const inactiveDomains = savedSettings.sites
        .filter((site) => !permissions[site.domain])
        .map((site) => site.domain);

      if (inactiveDomains.length > 0) {
        setErrorMessage(
          `Saved, but the overlay is not active for ${inactiveDomains.join(', ')}. Allow site access and save again to activate them.`,
        );
      } else if (!requestSucceeded) {
        setErrorMessage(
          'Settings were saved, but site access was not granted. Those domains are not active.',
        );
      } else {
        setStatusMessage(successMessage);
      }
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setIsSaving(false);
    }
  }

  function saveSettings(): void {
    if (!settings) {
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);

    const trimmedDuration = blockDurationInput.trim();
    const parsedDuration = Number(trimmedDuration);
    if (
      !/^\d+$/u.test(trimmedDuration) ||
      !Number.isInteger(parsedDuration) ||
      parsedDuration < 1
    ) {
      setErrorMessage('Block duration must be at least 1 minute.');
      return;
    }

    const validatedSites: TrackedSite[] = [];
    for (const site of settings.sites) {
      const rawLimit = (
        limitInputs[site.domain] ?? String(site.dailyLimitMinutes)
      ).trim();
      const parsedLimit = Number(rawLimit);
      if (
        !/^\d+$/u.test(rawLimit) ||
        !Number.isInteger(parsedLimit) ||
        parsedLimit < 1 ||
        parsedLimit > 1440
      ) {
        setErrorMessage(
          `The daily limit for "${site.domain}" must be 1–1440 minutes.`,
        );
        return;
      }
      validatedSites.push({
        domain: site.domain,
        dailyLimitMinutes: parsedLimit,
      });
    }

    const nextSettings: Settings = {
      ...settings,
      sites: validatedSites,
      blockDurationMinutes: parsedDuration,
    };

    const origins = nextSettings.sites
      .filter((site) => permissionStatus[site.domain] !== true)
      .flatMap((site) => getDomainOriginPatterns(site.domain));
    let permissionRequest: Promise<boolean> | undefined;

    if (origins.length > 0) {
      try {
        permissionRequest = chrome.permissions.request({ origins });
      } catch (error) {
        console.error('Could not request tracked-site permissions.', error);
      }
    }

    void persistSettings(nextSettings, 'Settings saved.', permissionRequest);
  }

  function resetSettings(): void {
    const defaults: Settings = {
      ...DEFAULT_SETTINGS,
      sites: DEFAULT_SETTINGS.sites.map((site) => ({ ...site })),
    };
    void persistSettings(defaults, 'Settings reset to defaults.');
    setDomainInput('');
  }

  if (!settings) {
    return (
      <main className="options-shell">
        <p className="options-loading" role="status">
          {errorMessage ?? 'Loading settings…'}
        </p>
      </main>
    );
  }

  return (
    <main className="options-shell">
      <header className="options-header">
        <div className="options-mark" aria-hidden="true">
          d
        </div>
        <div>
          <p className="options-eyebrow">A little more intention</p>
          <h1>Doomscroll Breaker settings</h1>
          <p className="options-intro">
            Choose the sites you want to spend less time scrolling.
          </p>
        </div>
      </header>

      <div className="settings-form">
        <section className="settings-card" aria-labelledby="sites-heading">
          <div className="section-heading">
            <div>
              <p className="section-kicker">Your focus list</p>
              <h2 id="sites-heading">Tracked domains</h2>
            </div>
            <span className="site-count">{settings.sites.length} sites</span>
          </div>

          <form className="domain-form" onSubmit={addDomain}>
            <label className="visually-hidden" htmlFor="domain-input">
              Website domain
            </label>
            <input
              autoComplete="url"
              disabled={isSaving}
              id="domain-input"
              inputMode="url"
              onChange={(event) => setDomainInput(event.target.value)}
              placeholder="youtube.com"
              type="text"
              value={domainInput}
            />
            <button
              className="button button--secondary"
              disabled={isSaving}
              type="submit"
            >
              Add domain
            </button>
          </form>
          <p className="field-hint">
            You can paste a URL; its protocol, www, and path will be removed.
            Saving requests access only for listed domains and their subdomains.
          </p>

          {settings.sites.length === 0 ? (
            <p className="empty-list">No domains are being tracked yet.</p>
          ) : (
            <ul className="site-list">
              {settings.sites.map((site) => (
                <li className="site-row" key={site.domain}>
                  <div className="site-domain">
                    <span className="site-dot" aria-hidden="true" />
                    <span className="site-domain__name">{site.domain}</span>
                    <span
                      className="permission-status"
                      data-active={permissionStatus[site.domain] === true}
                    >
                      {permissionStatus[site.domain] ? 'Active' : 'Not active'}
                    </span>
                  </div>
                  <label
                    className="limit-control"
                    htmlFor={`limit-${site.domain}`}
                  >
                    <span>Daily limit</span>
                    <input
                      disabled={isSaving}
                      id={`limit-${site.domain}`}
                      max={1440}
                      min={1}
                      onChange={(event) =>
                        updateSiteLimit(site.domain, event.target.value)
                      }
                      type="number"
                      value={
                        limitInputs[site.domain] ??
                        String(site.dailyLimitMinutes)
                      }
                    />
                    <span>min</span>
                  </label>
                  <button
                    aria-label={`Remove ${site.domain}`}
                    className="remove-button"
                    disabled={isSaving}
                    onClick={() => removeDomain(site.domain)}
                    type="button"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="settings-card" aria-labelledby="limit-heading">
          <div className="section-heading">
            <div>
              <p className="section-kicker">When time is up</p>
              <h2 id="limit-heading">Break settings</h2>
            </div>
          </div>

          <label className="block-duration" htmlFor="block-duration">
            <span>
              <strong>Block duration</strong>
              <small>
                How long to pause a site after choosing a manual block in
                sentence mode.
              </small>
            </span>
            <span className="duration-input">
              <input
                disabled={isSaving}
                id="block-duration"
                min={1}
                onChange={(event) => updateBlockDuration(event.target.value)}
                type="number"
                value={blockDurationInput}
              />
              <span>minutes</span>
            </span>
          </label>

          <fieldset className="continue-mode">
            <legend>When your daily limit is reached</legend>
            <label className="mode-option">
              <input
                checked={settings.continueMode === 'sentence'}
                disabled={isSaving}
                name="continue-mode"
                onChange={() =>
                  setSettings({ ...settings, continueMode: 'sentence' })
                }
                type="radio"
                value="sentence"
              />
              <span>
                <strong>Type a sentence to continue</strong>
                <small>Pause and reflect before continuing.</small>
              </span>
            </label>
            <label className="mode-option">
              <input
                checked={settings.continueMode === 'hard'}
                disabled={isSaving}
                name="continue-mode"
                onChange={() =>
                  setSettings({ ...settings, continueMode: 'hard' })
                }
                type="radio"
                value="hard"
              />
              <span>
                <strong>Hard block</strong>
                <small>
                  Block access until local midnight once your daily limit is
                  reached.
                </small>
              </span>
            </label>
          </fieldset>
        </section>

        {externalUpdateNotice && (
          <div className="feedback feedback--notice" role="status">
            <span>{externalUpdateNotice}</span>
            <button
              className="button button--secondary"
              disabled={isSaving}
              onClick={() => void reloadLatestSettings()}
              type="button"
            >
              Reload latest saved settings
            </button>
          </div>
        )}
        {errorMessage && (
          <p className="feedback feedback--error" role="alert">
            {errorMessage}
          </p>
        )}
        {statusMessage && (
          <p className="feedback feedback--success" role="status">
            {statusMessage}
          </p>
        )}

        <div className="options-actions">
          <button
            className="button button--quiet"
            disabled={isSaving}
            onClick={resetSettings}
            type="button"
          >
            Reset to defaults
          </button>
          <div className="options-actions__save">
            {hasUnsavedChanges && (
              <span className="unsaved-pill" role="status">
                Unsaved changes
              </span>
            )}
            <button
              className="button button--primary"
              disabled={isSaving}
              onClick={saveSettings}
              type="button"
            >
              {isSaving ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        </div>

        <SyncPanel />
      </div>
    </main>
  );
}
