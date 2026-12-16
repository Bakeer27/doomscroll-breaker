import { getDomainOriginPatterns } from '../permissions/domains';
import {
  BLOCK_EXPIRY_ALARM_PREFIX,
  planBlockReconciliation,
  shouldDomainBeBlocked,
} from '../blocking/logic';
import {
  readBlockingState,
  saveBlockingState,
  type BlockingState,
} from '../blocking/state';
import { isDomainOverLimit } from '../overlay/logic';
import { resolveTrackedDomain } from '../tracking/domain';
import { getLocalDateKey, getNextLocalMidnight } from '../tracking/time';
import { readSettings, type Settings } from '../settings/settings';
import {
  getDailyUsage,
  getOverlayPausedTabIds,
  saveOverlayPausedTabIds,
} from './storage';

const warnedPermissionDomains = new Set<string>();

export interface BlockReply {
  ok?: true;
  blockedUntil?: number;
  error?: string;
}

function getDomainFromSender(
  sender: chrome.runtime.MessageSender,
  settings: Settings,
): string | null {
  const url = sender.tab?.url ?? sender.url;
  if (!url) {
    return null;
  }

  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return null;
    }

    return resolveTrackedDomain(
      parsedUrl.hostname,
      settings.sites.map((site) => site.domain),
    );
  } catch {
    return null;
  }
}

async function getPermissionedDomains(
  settings: Settings,
): Promise<Set<string>> {
  const permissionedDomains = new Set<string>();

  for (const site of settings.sites) {
    const hasPermission = await chrome.permissions.contains({
      origins: getDomainOriginPatterns(site.domain),
    });

    if (hasPermission) {
      permissionedDomains.add(site.domain);
      warnedPermissionDomains.delete(site.domain);
    }
  }

  return permissionedDomains;
}

function reportMissingPermission(domain: string): void {
  if (warnedPermissionDomains.has(domain)) {
    return;
  }

  console.warn(
    `Skipping the block for ${domain}: optional host permission is not granted.`,
  );
  warnedPermissionDomains.add(domain);
}

function getAlarmName(domain: string): string {
  return `${BLOCK_EXPIRY_ALARM_PREFIX}${domain}`;
}

async function synchronizeBlockAlarms(
  blockedUntil: Readonly<Record<string, number>>,
  now: number,
): Promise<void> {
  const activeAlarmNames = new Set<string>();

  for (const [domain, deadline] of Object.entries(blockedUntil)) {
    if (!shouldDomainBeBlocked(deadline, now)) {
      continue;
    }

    const alarmName = getAlarmName(domain);
    activeAlarmNames.add(alarmName);
    chrome.alarms.create(alarmName, { when: deadline });
  }

  const alarms = await chrome.alarms.getAll();
  const obsoleteNames = alarms
    .filter(
      (alarm) =>
        alarm.name.startsWith(BLOCK_EXPIRY_ALARM_PREFIX) &&
        !activeAlarmNames.has(alarm.name),
    )
    .map((alarm) => alarm.name);

  if (obsoleteNames.length > 0) {
    await Promise.all(
      obsoleteNames.map((alarmName) => chrome.alarms.clear(alarmName)),
    );
  }
}

function makeBlockedPageUrl(domain: string, originalUrl: string): string {
  const blockedPageUrl = new URL(chrome.runtime.getURL('blocked.html'));
  blockedPageUrl.searchParams.set('domain', domain);
  blockedPageUrl.searchParams.set('format', 'encoded');
  blockedPageUrl.searchParams.set('url', originalUrl);
  return blockedPageUrl.href;
}

async function redirectExistingTabs(
  settings: Settings,
  permissionedDomains: ReadonlySet<string>,
  blockedUntil: Readonly<Record<string, number>>,
  now: number,
): Promise<void> {
  const blockedDomains = settings.sites
    .map((site) => site.domain)
    .filter(
      (domain) =>
        permissionedDomains.has(domain) &&
        shouldDomainBeBlocked(blockedUntil[domain], now),
    );

  if (blockedDomains.length === 0) {
    return;
  }

  const tabs = await chrome.tabs.query({});
  const redirectedTabIds = new Set<number>();

  for (const tab of tabs) {
    if (tab.id === undefined || !tab.url) {
      continue;
    }

    let url: URL;
    try {
      url = new URL(tab.url);
    } catch {
      continue;
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      continue;
    }

    const blockedDomain = resolveTrackedDomain(url.hostname, blockedDomains);
    if (!blockedDomain) {
      continue;
    }

    try {
      await chrome.tabs.update(tab.id, {
        url: makeBlockedPageUrl(blockedDomain, tab.url),
      });
      redirectedTabIds.add(tab.id);
    } catch (error) {
      console.warn(
        `Could not redirect tab ${tab.id} for the ${blockedDomain} block.`,
        error,
      );
    }
  }

  if (redirectedTabIds.size > 0) {
    const pausedTabIds = await getOverlayPausedTabIds();
    await saveOverlayPausedTabIds(
      pausedTabIds.filter((tabId) => !redirectedTabIds.has(tabId)),
    );
  }
}

function hasSameState(left: BlockingState, right: BlockingState): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function reconcileBlocks(
  settings: Settings,
  now = Date.now(),
): Promise<void> {
  const state = await readBlockingState();
  const originalState: BlockingState = {
    schemaVersion: state.schemaVersion,
    blockedUntil: { ...state.blockedUntil },
  };
  const trackedDomains = new Set(settings.sites.map((site) => site.domain));
  const permissionedDomains = await getPermissionedDomains(settings);
  const today = getLocalDateKey(now);
  const usage = await getDailyUsage();

  for (const [domain, deadline] of Object.entries(state.blockedUntil)) {
    if (!trackedDomains.has(domain)) {
      delete state.blockedUntil[domain];
    } else if (!permissionedDomains.has(domain)) {
      if (shouldDomainBeBlocked(deadline, now)) {
        reportMissingPermission(domain);
      }
      delete state.blockedUntil[domain];
    } else if (!shouldDomainBeBlocked(deadline, now)) {
      delete state.blockedUntil[domain];
    }
  }

  if (settings.continueMode === 'hard') {
    for (const site of settings.sites) {
      const secondsUsed = usage[today]?.[site.domain] ?? 0;
      if (!isDomainOverLimit(secondsUsed, site.dailyLimitMinutes, null, now)) {
        continue;
      }

      if (!permissionedDomains.has(site.domain)) {
        reportMissingPermission(site.domain);
        continue;
      }

      state.blockedUntil[site.domain] = Math.max(
        state.blockedUntil[site.domain] ?? 0,
        getNextLocalMidnight(now),
      );
    }
  }

  const blockedPageUrl = chrome.runtime.getURL('blocked.html');
  const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
  const plan = planBlockReconciliation(
    settings.sites.map((site) => site.domain),
    [...permissionedDomains],
    state.blockedUntil,
    existingRules,
    blockedPageUrl,
    now,
  );

  if (plan.removeRuleIds.length > 0) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: plan.removeRuleIds,
    });
  }

  for (const domain of plan.clearDomains) {
    delete state.blockedUntil[domain];
  }

  if (!hasSameState(originalState, state)) {
    await saveBlockingState(state);
  }

  await synchronizeBlockAlarms(state.blockedUntil, now);

  if (plan.addRules.length > 0) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      addRules: plan.addRules,
    });
  }

  await redirectExistingTabs(
    settings,
    permissionedDomains,
    state.blockedUntil,
    now,
  );
}

export async function requestDomainBlock(
  sender: chrome.runtime.MessageSender,
  now = Date.now(),
  explicitDomain?: string,
): Promise<BlockReply> {
  const settings = await readSettings();
  const domain =
    explicitDomain !== undefined
      ? (settings.sites.find((site) => site.domain === explicitDomain)
          ?.domain ?? null)
      : getDomainFromSender(sender, settings);
  if (!domain) {
    return { error: 'This domain is not currently being tracked.' };
  }

  const hasPermission = await chrome.permissions.contains({
    origins: getDomainOriginPatterns(domain),
  });
  if (!hasPermission) {
    reportMissingPermission(domain);
    return { error: `Site access is not active for ${domain}.` };
  }

  const deadline = now + settings.blockDurationMinutes * 60_000;
  if (!Number.isFinite(deadline)) {
    return { error: 'The configured block duration is too long.' };
  }

  const state = await readBlockingState();
  const blockedUntil = Math.max(state.blockedUntil[domain] ?? 0, deadline);
  state.blockedUntil[domain] = blockedUntil;
  await saveBlockingState(state);

  await reconcileBlocks(settings, now);
  return { ok: true, blockedUntil };
}
