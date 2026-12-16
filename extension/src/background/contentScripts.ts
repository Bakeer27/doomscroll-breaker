import {
  getContentScriptId,
  getContentScriptMatches,
} from '../permissions/domains';
import { resolveTrackedDomain } from '../tracking/domain';
import { readSettings, type Settings } from '../settings/settings';

const CONTENT_SCRIPT_ID_PREFIX = 'doomscroll-overlay-';
const CONTENT_SCRIPT_FILE = 'content.js';

interface DesiredContentScript {
  id: string;
  matches: string[];
  js: string[];
  runAt: chrome.extensionTypes.RunAt;
  persistAcrossSessions: boolean;
}

function isRegistrationCurrent(
  registration: chrome.scripting.RegisteredContentScript,
  desired: DesiredContentScript,
): boolean {
  return (
    JSON.stringify([...(registration.matches ?? [])].sort()) ===
      JSON.stringify([...desired.matches].sort()) &&
    JSON.stringify(registration.js ?? []) === JSON.stringify(desired.js) &&
    registration.runAt === desired.runAt &&
    registration.persistAcrossSessions === desired.persistAcrossSessions
  );
}

async function hasDomainPermission(domain: string): Promise<boolean> {
  return chrome.permissions.contains({
    origins: getContentScriptMatches(domain),
  });
}

async function buildDesiredScripts(
  settings: Settings,
): Promise<DesiredContentScript[]> {
  const desired: DesiredContentScript[] = [];

  for (const site of settings.sites) {
    if (await hasDomainPermission(site.domain)) {
      desired.push({
        id: getContentScriptId(site.domain),
        matches: getContentScriptMatches(site.domain),
        js: [CONTENT_SCRIPT_FILE],
        runAt: 'document_idle',
        persistAcrossSessions: true,
      });
    }
  }

  return desired;
}

async function removeObsoleteScripts(
  desired: readonly DesiredContentScript[],
): Promise<Set<string>> {
  const existing = await chrome.scripting.getRegisteredContentScripts();
  const desiredById = new Map(desired.map((script) => [script.id, script]));
  const obsoleteIds = existing
    .filter((script) => script.id.startsWith(CONTENT_SCRIPT_ID_PREFIX))
    .filter((script) => {
      const expected = desiredById.get(script.id);
      return !expected || !isRegistrationCurrent(script, expected);
    })
    .map((script) => script.id);

  if (obsoleteIds.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: obsoleteIds });
  }

  return new Set(obsoleteIds);
}

async function registerMissingScripts(
  desired: readonly DesiredContentScript[],
  removedIds: ReadonlySet<string>,
): Promise<void> {
  const existing = await chrome.scripting.getRegisteredContentScripts();
  const existingIds = new Set(
    existing
      .filter((script) => script.id.startsWith(CONTENT_SCRIPT_ID_PREFIX))
      .map((script) => script.id),
  );
  const missing = desired.filter(
    (script) => !existingIds.has(script.id) || removedIds.has(script.id),
  );

  if (missing.length > 0) {
    await chrome.scripting.registerContentScripts(missing);
  }
}

async function injectIntoOpenTabs(settings: Settings): Promise<void> {
  const tabs = await chrome.tabs.query({});

  for (const tab of tabs) {
    if (tab.id === undefined || !tab.url) {
      continue;
    }

    let hostname: string;
    try {
      const url = new URL(tab.url);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        continue;
      }
      hostname = url.hostname;
    } catch {
      continue;
    }

    const domain = resolveTrackedDomain(
      hostname,
      settings.sites.map((site) => site.domain),
    );

    if (domain && (await hasDomainPermission(domain))) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: [CONTENT_SCRIPT_FILE],
        });
      } catch (error) {
        console.warn(
          `Could not inject the overlay into tab ${tab.id} (${domain}).`,
          error,
        );
      }
    }
  }
}

export async function syncContentScripts(
  options: { injectOpenTabs?: boolean } = {},
): Promise<void> {
  const settings = await readSettings();
  const desired = await buildDesiredScripts(settings);
  const removedIds = await removeObsoleteScripts(desired);

  await registerMissingScripts(desired, removedIds);
  if (options.injectOpenTabs !== false) {
    await injectIntoOpenTabs(settings);
  }
}
