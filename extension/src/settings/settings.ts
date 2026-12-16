import { normalizeDomain } from '../tracking/domain';

export const TRACKING_SETTINGS_KEY = 'trackingSettings';
export const SETTINGS_SCHEMA_VERSION = 1;
export const DEFAULT_DAILY_LIMIT_MINUTES = 60;

export type ContinueMode = 'sentence' | 'hard';

export interface TrackedSite {
  domain: string;
  dailyLimitMinutes: number;
}

export interface Settings {
  schemaVersion: number;
  sites: TrackedSite[];
  blockDurationMinutes: number;
  continueMode: ContinueMode;
}

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  sites: [
    { domain: 'youtube.com', dailyLimitMinutes: DEFAULT_DAILY_LIMIT_MINUTES },
    { domain: 'reddit.com', dailyLimitMinutes: DEFAULT_DAILY_LIMIT_MINUTES },
    { domain: 'x.com', dailyLimitMinutes: DEFAULT_DAILY_LIMIT_MINUTES },
  ],
  blockDurationMinutes: 10,
  continueMode: 'sentence',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSites(value: unknown): TrackedSite[] {
  if (!Array.isArray(value)) {
    throw new Error('Tracked domains must be a list.');
  }

  const seenDomains = new Set<string>();

  return value.map((site): TrackedSite => {
    if (!isRecord(site) || typeof site.domain !== 'string') {
      throw new Error('A tracked domain has an invalid format.');
    }

    const domain = normalizeDomain(site.domain);
    const dailyLimitMinutes = site.dailyLimitMinutes;

    if (!domain) {
      throw new Error(`"${site.domain}" is not a valid domain.`);
    }

    if (
      typeof dailyLimitMinutes !== 'number' ||
      !Number.isInteger(dailyLimitMinutes) ||
      dailyLimitMinutes < 1 ||
      dailyLimitMinutes > 1440
    ) {
      throw new Error(
        `The daily limit for "${domain}" must be 1–1440 minutes.`,
      );
    }

    if (seenDomains.has(domain)) {
      throw new Error(`The domain "${domain}" is already being tracked.`);
    }

    seenDomains.add(domain);
    return { domain, dailyLimitMinutes };
  });
}

export function validateSettings(value: unknown): Settings {
  if (!isRecord(value) || value.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
    throw new Error('Settings have an unsupported schema version.');
  }

  const blockDurationMinutes = value.blockDurationMinutes;
  const continueMode = value.continueMode;

  if (
    typeof blockDurationMinutes !== 'number' ||
    !Number.isInteger(blockDurationMinutes) ||
    blockDurationMinutes < 1
  ) {
    throw new Error('Block duration must be at least 1 minute.');
  }

  if (continueMode !== 'sentence' && continueMode !== 'hard') {
    throw new Error('Choose a valid continuation mode.');
  }

  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    sites: parseSites(value.sites),
    blockDurationMinutes,
    continueMode,
  };
}

function migrateStoredSettings(value: unknown): Settings {
  if (!isRecord(value)) {
    throw new Error('Stored settings have an invalid format.');
  }

  // Versionless settings are from Phase 2; preserve their sites and add the new fields.
  if (value.schemaVersion === undefined || value.schemaVersion === 0) {
    return {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      sites: parseSites(value.sites),
      blockDurationMinutes: 10,
      continueMode: 'sentence',
    };
  }

  return validateSettings(value);
}

function cloneDefaultSettings(): Settings {
  return {
    ...DEFAULT_SETTINGS,
    sites: DEFAULT_SETTINGS.sites.map((site) => ({ ...site })),
  };
}

export async function readSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get(TRACKING_SETTINGS_KEY);
  const value = stored[TRACKING_SETTINGS_KEY];

  if (value === undefined) {
    const defaults = cloneDefaultSettings();
    await chrome.storage.local.set({ [TRACKING_SETTINGS_KEY]: defaults });
    return defaults;
  }

  const settings = migrateStoredSettings(value);
  if (!isRecord(value) || value.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
    await chrome.storage.local.set({ [TRACKING_SETTINGS_KEY]: settings });
  }

  return settings;
}

export async function writeSettings(value: unknown): Promise<Settings> {
  const settings = validateSettings(value);
  await chrome.storage.local.set({ [TRACKING_SETTINGS_KEY]: settings });
  return settings;
}
