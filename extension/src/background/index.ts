import {
  getOverlayPausedTabIds,
  getDailyUsage,
  PAUSED_UNTIL_KEY,
  getPausedUntil,
  getTrackingCheckpoint,
  getUnlocksUntil,
  pruneStoredDailyUsage,
  saveDailyUsage,
  saveOverlayPausedTabIds,
  savePausedUntil,
  saveTrackingCheckpoint,
  type DailyUsage,
  type TrackingCheckpoint,
} from './storage';
import { resolveTrackedDomain } from '../tracking/domain';
import { getDomainOriginPatterns } from '../permissions/domains';
import {
  getCreditableElapsedMs,
  getLocalDateKey,
  splitElapsedByLocalDayWithRemainder,
} from '../tracking/time';
import { createPauseUntil, isTrackingPaused } from '../tracking/pause';
import { TRACKING_MESSAGE_TYPES } from '../tracking/messages';
import { syncContentScripts } from './contentScripts';
import {
  getOverlayStateForSender,
  requestSentenceUnlock,
  sendOverlayState,
  UNLOCK_ALARM_PREFIX,
} from './overlay';
import {
  BLOCK_EXPIRY_ALARM_PREFIX,
  shouldDomainBeBlocked,
} from '../blocking/logic';
import { readBlockingState } from '../blocking/state';
import { reconcileBlocks, requestDomainBlock } from './blocking';
import { OVERLAY_MESSAGE_TYPES } from '../overlay/messages';
import {
  readSettings,
  TRACKING_SETTINGS_KEY,
  type Settings,
  type TrackedSite,
} from '../settings/settings';
import {
  connectBackend,
  disconnectBackend,
  handleBackendPermissionChange,
  initializeBackendSync,
  reconcileBackendSyncAlarms,
  resolveSettingsConflict,
  runSync,
  scheduleSettingsSync,
  SYNC_PERIODIC_ALARM,
  SYNC_RETRY_ALARM,
  SYNC_SETTINGS_DEBOUNCE_ALARM,
} from '../sync/service';
import { readSyncStatus, SYNC_CONNECTION_KEY } from '../sync/state';

const TRACKING_ALARM_NAME = 'active-time-tracking';
const LIMIT_REACHED_ALARM_NAME = 'active-limit-reached';
const TRACKING_PAUSE_ALARM_NAME = 'tracking-pause-expiry';
const DAILY_USAGE_PRUNE_ALARM_NAME = 'daily-usage-prune';
const ALARM_INTERVAL_MINUTES = 1;
const ALARM_INTERVAL_MS = ALARM_INTERVAL_MINUTES * 60_000;
const DAILY_USAGE_PRUNE_INTERVAL_MINUTES = 24 * 60;
const IDLE_THRESHOLD_SECONDS = 60;

interface BrowserContext {
  tabId: number | null;
  currentDomain: string | null;
  eligibleDomain: string | null;
}

let reconciliationQueue: Promise<void> = Promise.resolve();

async function ensureSettingsAndAlarm(): Promise<void> {
  await readSettings();

  const alarm = await chrome.alarms.get(TRACKING_ALARM_NAME);
  if (!alarm) {
    chrome.alarms.create(TRACKING_ALARM_NAME, {
      periodInMinutes: ALARM_INTERVAL_MINUTES,
    });
  }

  const pruneAlarm = await chrome.alarms.get(DAILY_USAGE_PRUNE_ALARM_NAME);
  if (!pruneAlarm) {
    chrome.alarms.create(DAILY_USAGE_PRUNE_ALARM_NAME, {
      periodInMinutes: DAILY_USAGE_PRUNE_INTERVAL_MINUTES,
    });
  }

  const pausedUntil = await getPausedUntil();
  if (pausedUntil !== null && isTrackingPaused(pausedUntil, Date.now())) {
    chrome.alarms.create(TRACKING_PAUSE_ALARM_NAME, {
      when: pausedUntil,
    });
  } else if (pausedUntil !== null) {
    await savePausedUntil(null);
    await chrome.alarms.clear(TRACKING_PAUSE_ALARM_NAME);
  }

  chrome.idle.setDetectionInterval(IDLE_THRESHOLD_SECONDS);
  await chrome.action.setBadgeBackgroundColor({ color: '#42644e' });

  const unlocksUntil = await getUnlocksUntil();
  for (const [domain, unlockUntil] of Object.entries(unlocksUntil)) {
    if (unlockUntil > Date.now()) {
      chrome.alarms.create(`${UNLOCK_ALARM_PREFIX}${domain}`, {
        when: unlockUntil,
      });
    }
  }
}

async function getBrowserContext(
  settings: Settings,
  now: number,
): Promise<BrowserContext> {
  const [idleState, focusedWindow] = await Promise.all([
    chrome.idle.queryState(IDLE_THRESHOLD_SECONDS),
    chrome.windows.getLastFocused({ windowTypes: ['normal'] }),
  ]);

  if (!focusedWindow.focused || focusedWindow.id === undefined) {
    return { tabId: null, currentDomain: null, eligibleDomain: null };
  }

  // Only the active tab in the focused browser window can accrue time.
  const [activeTab] = await chrome.tabs.query({
    active: true,
    windowId: focusedWindow.id,
  });

  const url = activeTab?.url;
  if (!url) {
    return {
      tabId: activeTab?.id ?? null,
      currentDomain: null,
      eligibleDomain: null,
    };
  }

  let hostname: string;
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return {
        tabId: activeTab?.id ?? null,
        currentDomain: null,
        eligibleDomain: null,
      };
    }
    hostname = parsedUrl.hostname;
  } catch {
    return {
      tabId: activeTab?.id ?? null,
      currentDomain: null,
      eligibleDomain: null,
    };
  }

  let domain = resolveTrackedDomain(
    hostname,
    settings.sites.map((site) => site.domain),
  );
  if (domain) {
    const hasPermission = await chrome.permissions.contains({
      origins: getDomainOriginPatterns(domain),
    });
    if (!hasPermission) {
      domain = null;
    }
  }

  const [pausedTabIds, blockingState, pausedUntil] = await Promise.all([
    getOverlayPausedTabIds(),
    readBlockingState(),
    getPausedUntil(),
  ]);
  const overlayIsVisible =
    activeTab?.id !== undefined && pausedTabIds.includes(activeTab.id);
  const blockedDomain = resolveTrackedDomain(
    hostname,
    Object.entries(blockingState.blockedUntil)
      .filter(([, deadline]) => shouldDomainBeBlocked(deadline, now))
      .map(([blocked]) => blocked),
  );

  return {
    tabId: activeTab?.id ?? null,
    currentDomain: domain,
    eligibleDomain:
      idleState === 'active' &&
      !overlayIsVisible &&
      !blockedDomain &&
      !isTrackingPaused(pausedUntil, now)
        ? domain
        : null,
  };
}

function getSite(
  domain: string,
  sites: readonly TrackedSite[],
): TrackedSite | undefined {
  return sites.find((site) => site.domain === domain);
}

async function updateBadge(
  domain: string | null,
  settings: Settings,
  now: number,
  usage?: DailyUsage,
): Promise<void> {
  const site = domain ? getSite(domain, settings.sites) : undefined;

  if (!site) {
    await chrome.action.setBadgeText({ text: '' });
    await chrome.action.setTitle({ title: 'Doomscroll Breaker' });
    return;
  }

  const resolvedUsage = usage ?? (await getDailyUsage());
  const date = getLocalDateKey(now);
  const secondsUsed = resolvedUsage[date]?.[site.domain] ?? 0;
  const remainingMinutes = Math.max(
    0,
    Math.ceil(site.dailyLimitMinutes - secondsUsed / 60),
  );
  const badgeText = remainingMinutes > 999 ? '999+' : String(remainingMinutes);

  await chrome.action.setBadgeText({ text: badgeText });
  await chrome.action.setTitle({
    title: `Doomscroll Breaker - ${site.domain}: ${remainingMinutes} min remaining`,
  });
}

export async function syncLimitReachedAlarm(
  eligibleDomain: string | null,
  settings: Settings,
  usage: DailyUsage,
  remainderMs: number,
  now: number,
): Promise<void> {
  const site = eligibleDomain
    ? getSite(eligibleDomain, settings.sites)
    : undefined;
  if (site) {
    const secondsUsed = usage[getLocalDateKey(now)]?.[site.domain] ?? 0;
    const remainingSeconds = site.dailyLimitMinutes * 60 - secondsUsed;
    if (remainingSeconds > 0) {
      const remainingMs = Math.max(250, remainingSeconds * 1000 - remainderMs);
      chrome.alarms.create(LIMIT_REACHED_ALARM_NAME, {
        when: now + remainingMs,
      });
      return;
    }
  }

  await chrome.alarms.clear(LIMIT_REACHED_ALARM_NAME);
}

async function reconcileTracking(): Promise<void> {
  const now = Date.now();
  const settings = await readSettings();
  const context = await getBrowserContext(settings, now);
  const checkpoint = await getTrackingCheckpoint();

  if (!checkpoint) {
    // Session storage clears on browser restart, so a missing checkpoint starts a fresh baseline.
    await saveTrackingCheckpoint({
      lastEvaluatedAt: now,
      activeDomain: context.eligibleDomain,
      remainderMs: 0,
    });
    const usage =
      context.currentDomain || context.eligibleDomain
        ? await getDailyUsage()
        : {};
    await updateBadge(context.currentDomain, settings, now, usage);
    await syncLimitReachedAlarm(
      context.eligibleDomain,
      settings,
      usage,
      0,
      now,
    );
    await notifyActiveTab(context, settings);
    return;
  }

  const elapsedMs = getCreditableElapsedMs(
    checkpoint.lastEvaluatedAt,
    now,
    ALARM_INTERVAL_MS,
  );
  let usage: DailyUsage | null = null;
  let nextRemainderMs = 0;

  if (checkpoint.activeDomain && elapsedMs > 0) {
    const result = splitElapsedByLocalDayWithRemainder(
      checkpoint.activeDomain,
      checkpoint.lastEvaluatedAt,
      elapsedMs,
      checkpoint.remainderMs ?? 0,
    );

    if (result.increments.length > 0) {
      usage = await getDailyUsage();
      for (const increment of result.increments) {
        usage[increment.date] ??= {};
        usage[increment.date][increment.domain] =
          (usage[increment.date][increment.domain] ?? 0) + increment.seconds;
      }

      await saveDailyUsage(usage);
    }

    if (
      context.eligibleDomain &&
      context.eligibleDomain === checkpoint.activeDomain
    ) {
      nextRemainderMs = result.remainderMs;
    }
  } else if (
    context.eligibleDomain &&
    context.eligibleDomain === checkpoint.activeDomain &&
    now === checkpoint.lastEvaluatedAt
  ) {
    nextRemainderMs = checkpoint.remainderMs ?? 0;
  }

  const nextCheckpoint: TrackingCheckpoint = {
    lastEvaluatedAt: now,
    activeDomain: context.eligibleDomain,
    remainderMs: nextRemainderMs,
  };
  await saveTrackingCheckpoint(nextCheckpoint);

  const resolvedUsage =
    usage ??
    (context.currentDomain || context.eligibleDomain
      ? await getDailyUsage()
      : {});
  await updateBadge(context.currentDomain, settings, now, resolvedUsage);
  await syncLimitReachedAlarm(
    context.eligibleDomain,
    settings,
    resolvedUsage,
    nextRemainderMs,
    now,
  );
  await notifyActiveTab(context, settings);
}

async function reconcileAll(): Promise<void> {
  await reconcileExpiredPause();
  // Account for active time before blocking, then reset the checkpoint on the blocked page.
  await reconcileTracking();
  await reconcileBlocks(await readSettings());
  await reconcileTracking();
}

async function reconcileExpiredPause(now = Date.now()): Promise<void> {
  const pausedUntil = await getPausedUntil();
  if (pausedUntil === null) {
    return;
  }

  if (isTrackingPaused(pausedUntil, now)) {
    chrome.alarms.create(TRACKING_PAUSE_ALARM_NAME, {
      when: pausedUntil,
    });
    return;
  }

  await savePausedUntil(null);
  await chrome.alarms.clear(TRACKING_PAUSE_ALARM_NAME);
}

async function notifyActiveTab(
  context: BrowserContext,
  settings: Settings,
): Promise<void> {
  if (context.tabId !== null && context.currentDomain) {
    await sendOverlayState(context.tabId, context.currentDomain, settings);
  }
}

function enqueueTask(task: () => Promise<void>): void {
  reconciliationQueue = reconciliationQueue
    .then(task)
    .catch((error: unknown) => {
      console.error(
        'Doomscroll Breaker could not update its background state.',
        error,
      );
    });
}

function enqueueReconciliation(): void {
  enqueueTask(reconcileAll);
}

function enqueueSettingsSync(): void {
  enqueueTask(async () => {
    await syncContentScripts();
    await reconcileAll();
  });
}

function enqueueInitialization(): void {
  enqueueTask(async () => {
    await ensureSettingsAndAlarm();
    await pruneStoredDailyUsage();
    await syncContentScripts({ injectOpenTabs: true });
    await reconcileAll();
    void initializeBackendSync().catch((error: unknown) => {
      console.error('Could not initialize backend sync.', error);
    });
  });
}

function enqueueWakeup(): void {
  enqueueTask(async () => {
    await ensureSettingsAndAlarm();
    void reconcileBackendSyncAlarms().catch((error: unknown) => {
      console.error('Could not reconcile backend sync alarms.', error);
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  enqueueInitialization();
});

chrome.runtime.onStartup.addListener(() => {
  enqueueInitialization();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (
    alarm.name === SYNC_PERIODIC_ALARM ||
    alarm.name === SYNC_RETRY_ALARM ||
    alarm.name === SYNC_SETTINGS_DEBOUNCE_ALARM
  ) {
    void runSync(alarm.name === SYNC_SETTINGS_DEBOUNCE_ALARM).catch(
      (error: unknown) => {
        console.error('Backend sync could not run.', error);
      },
    );
    return;
  }

  if (alarm.name === DAILY_USAGE_PRUNE_ALARM_NAME) {
    enqueueTask(async () => {
      await pruneStoredDailyUsage();
      await reconcileAll();
    });
    return;
  }

  if (
    alarm.name === TRACKING_ALARM_NAME ||
    alarm.name === LIMIT_REACHED_ALARM_NAME ||
    alarm.name === TRACKING_PAUSE_ALARM_NAME ||
    alarm.name.startsWith(UNLOCK_ALARM_PREFIX) ||
    alarm.name.startsWith(BLOCK_EXPIRY_ALARM_PREFIX)
  ) {
    enqueueReconciliation();
  }
});

chrome.tabs.onActivated.addListener(enqueueReconciliation);
chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    enqueueReconciliation();
  }
});
chrome.windows.onFocusChanged.addListener(enqueueReconciliation);
chrome.idle.onStateChanged.addListener(enqueueReconciliation);
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local') {
    if (changes[SYNC_CONNECTION_KEY]) {
      void reconcileBackendSyncAlarms().catch(() => {
        console.error('Could not reconcile backend sync alarms.');
      });
    }
    if (changes[TRACKING_SETTINGS_KEY]) {
      enqueueSettingsSync();
      void scheduleSettingsSync().catch((error: unknown) => {
        console.error('Could not schedule settings sync.', error);
      });
    } else if (changes[PAUSED_UNTIL_KEY]) {
      enqueueReconciliation();
    }
  }
});

chrome.permissions.onAdded.addListener(() => {
  enqueueSettingsSync();
  void runSync(true).catch(() => {
    console.error(
      'Backend sync could not resume after permission was granted.',
    );
  });
});
chrome.permissions.onRemoved.addListener(() => {
  enqueueSettingsSync();
  void handleBackendPermissionChange().catch(() => {
    console.error('Could not update backend permission status.');
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isExtensionPageSender(
  sender: chrome.runtime.MessageSender,
): boolean {
  return (
    sender.id === chrome.runtime.id &&
    typeof sender.url === 'string' &&
    sender.url.startsWith(chrome.runtime.getURL(''))
  );
}

async function updateOverlayPause(
  tabId: number,
  isVisible: boolean,
): Promise<void> {
  // Reconcile on both sides so time spent reading or typing in the overlay is excluded.
  await reconcileTracking();
  const pausedTabIds = await getOverlayPausedTabIds();
  if (isVisible) {
    const [tab, settings, blockingState] = await Promise.all([
      chrome.tabs.get(tabId),
      readSettings(),
      readBlockingState(),
    ]);
    let domain: string | null = null;
    if (tab.url) {
      try {
        const url = new URL(tab.url);
        if (url.protocol === 'http:' || url.protocol === 'https:') {
          domain = resolveTrackedDomain(
            url.hostname,
            settings.sites.map((site) => site.domain),
          );
        }
      } catch {
        domain = null;
      }
    }

    if (
      !domain ||
      shouldDomainBeBlocked(blockingState.blockedUntil[domain], Date.now())
    ) {
      await saveOverlayPausedTabIds(
        pausedTabIds.filter((pausedTabId) => pausedTabId !== tabId),
      );
      await reconcileTracking();
      return;
    }
  }

  const updatedTabIds = isVisible
    ? [...new Set([...pausedTabIds, tabId])]
    : pausedTabIds.filter((pausedTabId) => pausedTabId !== tabId);

  await saveOverlayPausedTabIds(updatedTabIds);
  await reconcileTracking();
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    sender.id !== chrome.runtime.id ||
    !isRecord(message) ||
    typeof message.type !== 'string'
  ) {
    return false;
  }

  if (message.type === 'sync:get-status') {
    if (!isExtensionPageSender(sender)) {
      sendResponse({ error: 'Unauthorized message sender.' });
      return false;
    }
    void readSyncStatus()
      .then(sendResponse)
      .catch((error: unknown) => {
        console.error('Could not read sync status.', error);
        sendResponse({ error: 'Could not read the current sync status.' });
      });
    return true;
  }

  if (message.type === 'sync:connect') {
    if (!isExtensionPageSender(sender)) {
      sendResponse({ error: 'Unauthorized message sender.' });
      return false;
    }
    if (typeof message.backendUrl !== 'string') {
      sendResponse({ error: 'Enter a valid backend URL.' });
      return false;
    }
    void connectBackend(message.backendUrl)
      .then(() => readSyncStatus())
      .then((status) => sendResponse({ ok: true, status }))
      .catch((error: unknown) => {
        sendResponse({
          error:
            error instanceof Error
              ? error.message
              : 'Could not connect to the backend.',
        });
      });
    return true;
  }

  if (message.type === 'sync:now') {
    if (!isExtensionPageSender(sender)) {
      sendResponse({ error: 'Unauthorized message sender.' });
      return false;
    }
    void runSync(true)
      .then(() => readSyncStatus())
      .then((status) => sendResponse({ ok: true, status }))
      .catch((error: unknown) => {
        console.error('Could not run a manual backend sync.', error);
        sendResponse({ error: 'Could not run sync. Please try again.' });
      });
    return true;
  }

  if (message.type === 'sync:disconnect') {
    if (!isExtensionPageSender(sender)) {
      sendResponse({ error: 'Unauthorized message sender.' });
      return false;
    }
    void disconnectBackend()
      .then(() => sendResponse({ ok: true }))
      .catch((error: unknown) => {
        console.error('Could not disconnect backend sync.', error);
        sendResponse({ error: 'Could not disconnect backend sync.' });
      });
    return true;
  }

  if (message.type === 'sync:settings-decision') {
    if (!isExtensionPageSender(sender)) {
      sendResponse({ error: 'Unauthorized message sender.' });
      return false;
    }
    const choice = message.choice;
    if (choice !== 'server' && choice !== 'local' && choice !== 'cancel') {
      sendResponse({ error: 'Choose valid settings conflict resolution.' });
      return false;
    }
    void resolveSettingsConflict(choice)
      .then(() => readSyncStatus())
      .then((status) => sendResponse({ ok: true, status }))
      .catch((error: unknown) => {
        sendResponse({
          error:
            error instanceof Error
              ? error.message
              : 'Could not resolve the settings conflict.',
        });
      });
    return true;
  }

  if (message.type === OVERLAY_MESSAGE_TYPES.getState) {
    void getOverlayStateForSender(sender)
      .then(sendResponse)
      .catch((error: unknown) => {
        console.error('Could not read the current site limit.', error);
        sendResponse({
          error: 'Could not read this site’s limit. Please try again.',
        });
      });
    return true;
  }

  if (message.type === OVERLAY_MESSAGE_TYPES.unlock) {
    void requestSentenceUnlock(sender, message.sentence)
      .then((reply) => {
        sendResponse(reply);
        enqueueReconciliation();
      })
      .catch((error: unknown) => {
        console.error('Could not unlock additional site time.', error);
        sendResponse({
          error: 'Could not unlock more time. Please try again.',
        });
      });
    return true;
  }

  if (message.type === OVERLAY_MESSAGE_TYPES.block) {
    const explicitDomain =
      typeof message.domain === 'string' && isExtensionPageSender(sender)
        ? message.domain
        : undefined;
    enqueueTask(async () => {
      try {
        await reconcileTracking();
        const reply = await requestDomainBlock(
          sender,
          Date.now(),
          explicitDomain,
        );
        if (reply.ok) {
          await reconcileTracking();
        }
        sendResponse(reply);
      } catch (error) {
        console.error('Could not block the current site.', error);
        sendResponse({ error: 'Could not block this site. Please try again.' });
      }
    });
    return true;
  }

  if (message.type === OVERLAY_MESSAGE_TYPES.reconcileBlocking) {
    if (!isExtensionPageSender(sender)) {
      sendResponse({ error: 'Unauthorized message sender.' });
      return false;
    }
    enqueueTask(async () => {
      try {
        await reconcileAll();
        sendResponse({ ok: true });
      } catch (error) {
        console.error('Could not reconcile the active site block.', error);
        sendResponse({ error: 'Could not finish unblocking this site yet.' });
      }
    });
    return true;
  }

  if (message.type === TRACKING_MESSAGE_TYPES.reconcile) {
    if (!isExtensionPageSender(sender)) {
      sendResponse({ error: 'Unauthorized message sender.' });
      return false;
    }
    enqueueTask(async () => {
      try {
        await reconcileAll();
        sendResponse({ ok: true });
      } catch (error) {
        console.error('Could not reconcile active time tracking.', error);
        sendResponse({ error: 'Could not refresh tracking state.' });
      }
    });
    return true;
  }

  if (
    message.type === TRACKING_MESSAGE_TYPES.pause ||
    message.type === TRACKING_MESSAGE_TYPES.resume
  ) {
    if (!isExtensionPageSender(sender)) {
      sendResponse({
        pausedUntil: null,
        error: 'Unauthorized message sender.',
      });
      return false;
    }
    enqueueTask(async () => {
      try {
        await reconcileExpiredPause();
        // Reconcile on both sides of the storage change to avoid crediting time across pause boundaries.
        await reconcileTracking();

        if (message.type === TRACKING_MESSAGE_TYPES.pause) {
          const pausedUntil = createPauseUntil(Date.now());
          await savePausedUntil(pausedUntil);
          chrome.alarms.create(TRACKING_PAUSE_ALARM_NAME, {
            when: pausedUntil,
          });
          await reconcileTracking();
          sendResponse({ pausedUntil });
        } else {
          await savePausedUntil(null);
          await chrome.alarms.clear(TRACKING_PAUSE_ALARM_NAME);
          await reconcileTracking();
          sendResponse({ pausedUntil: null });
        }
      } catch (error) {
        console.error('Could not update the tracking pause.', error);
        sendResponse({
          pausedUntil: null,
          error: 'Could not update the tracking pause. Please try again.',
        });
      }
    });
    return true;
  }

  if (message.type === OVERLAY_MESSAGE_TYPES.visibility) {
    const tabId = sender.tab?.id;
    const isVisible = message.visible;
    if (tabId === undefined || typeof isVisible !== 'boolean') {
      sendResponse({ error: 'Invalid overlay visibility update.' });
      return false;
    }

    enqueueTask(() => updateOverlayPause(tabId, isVisible));
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === OVERLAY_MESSAGE_TYPES.closeTab) {
    const tabId = sender.tab?.id;
    if (tabId === undefined) {
      sendResponse({ error: 'No browser tab was provided.' });
      return false;
    }

    void chrome.tabs
      .remove(tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((error: unknown) => {
        console.error('Could not close the current browser tab.', error);
        sendResponse({ error: 'Could not close this tab.' });
      });
    return true;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  enqueueTask(async () => {
    const pausedTabIds = await getOverlayPausedTabIds();
    if (pausedTabIds.includes(tabId)) {
      await saveOverlayPausedTabIds(
        pausedTabIds.filter((pausedTabId) => pausedTabId !== tabId),
      );
    }
    await reconcileTracking();
  });
});

enqueueWakeup();
