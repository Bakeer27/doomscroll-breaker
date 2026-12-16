import { getDomainOriginPatterns } from '../permissions/domains';
import {
  isDomainOverLimit,
  createUnlockUntil,
  isValidUnlockSentence,
} from '../overlay/logic';
import {
  OVERLAY_MESSAGE_TYPES,
  type OverlayReply,
  type OverlayState,
} from '../overlay/messages';
import { resolveTrackedDomain } from '../tracking/domain';
import { getLocalDateKey } from '../tracking/time';
import { readSettings, type Settings } from '../settings/settings';
import { getDailyUsage, getUnlocksUntil, saveUnlockUntil } from './storage';

export const UNLOCK_ALARM_PREFIX = 'overlay-unlock-expiry:';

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

export async function getOverlayState(
  domain: string,
  settings: Settings,
  now = Date.now(),
): Promise<OverlayState | null> {
  const site = settings.sites.find(
    (trackedSite) => trackedSite.domain === domain,
  );
  if (!site) {
    return null;
  }

  const hasPermission = await chrome.permissions.contains({
    origins: getDomainOriginPatterns(domain),
  });
  if (!hasPermission) {
    return null;
  }

  const [usage, unlocksUntil] = await Promise.all([
    getDailyUsage(),
    getUnlocksUntil(),
  ]);
  const secondsUsed = usage[getLocalDateKey(now)]?.[domain] ?? 0;
  const unlockUntil = unlocksUntil[domain] ?? null;

  return {
    domain,
    secondsUsed,
    dailyLimitMinutes: site.dailyLimitMinutes,
    blockDurationMinutes: settings.blockDurationMinutes,
    mode: settings.continueMode,
    isOverLimit: isDomainOverLimit(
      secondsUsed,
      site.dailyLimitMinutes,
      unlockUntil,
      now,
    ),
    unlockUntil,
  };
}

export async function getOverlayStateForSender(
  sender: chrome.runtime.MessageSender,
): Promise<OverlayReply> {
  const settings = await readSettings();
  const domain = getDomainFromSender(sender, settings);
  return { state: domain ? await getOverlayState(domain, settings) : null };
}

export async function requestSentenceUnlock(
  sender: chrome.runtime.MessageSender,
  sentence: unknown,
): Promise<OverlayReply> {
  if (typeof sentence !== 'string' || !isValidUnlockSentence(sentence)) {
    return {
      error: 'Enter a unique sentence with at least 20 characters to continue.',
    };
  }

  const settings = await readSettings();
  const domain = getDomainFromSender(sender, settings);
  if (!domain) {
    return { error: 'This domain is not currently being tracked.' };
  }

  const state = await getOverlayState(domain, settings);
  if (!state) {
    return { error: 'Site access is not active for this domain.' };
  }

  if (state.mode !== 'sentence') {
    return { error: 'Sentence unlocks are disabled for this domain.' };
  }

  if (!state.isOverLimit) {
    return { state };
  }

  const unlockUntil = createUnlockUntil(Date.now());
  await saveUnlockUntil(domain, unlockUntil);
  chrome.alarms.create(`${UNLOCK_ALARM_PREFIX}${domain}`, {
    when: unlockUntil,
  });

  return {
    state: await getOverlayState(domain, settings),
  };
}

export async function sendOverlayState(
  tabId: number,
  domain: string,
  settings: Settings,
): Promise<void> {
  const hasPermission = await chrome.permissions.contains({
    origins: getDomainOriginPatterns(domain),
  });
  if (!hasPermission) {
    return;
  }

  const state = await getOverlayState(domain, settings);
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: OVERLAY_MESSAGE_TYPES.state,
      state,
    });
  } catch (error) {
    console.warn(
      `Could not notify tab ${tabId} about the ${domain} limit.`,
      error,
    );
  }
}
