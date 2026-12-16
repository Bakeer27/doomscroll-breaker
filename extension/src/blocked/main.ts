import './blocked.css';

import { BLOCKED_UNTIL_KEY, readBlockingState } from '../blocking/state';
import { shouldDomainBeBlocked, validateOriginalUrl } from '../blocking/logic';
import { OVERLAY_MESSAGE_TYPES } from '../overlay/messages';
import { normalizeDomain } from '../tracking/domain';
import { formatSeconds } from '../tracking/time';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) {
  throw new Error('The blocked page is missing its application root.');
}

interface BlockedPageParameters {
  domain: string;
  originalUrl: string | null;
}

function getOriginalUrl(
  rawOriginalUrl: string,
  isEncoded: boolean,
): string | null {
  try {
    return isEncoded
      ? decodeURIComponent(rawOriginalUrl)
      : `${rawOriginalUrl}${window.location.hash}`;
  } catch {
    return null;
  }
}

function readPageParameters(): BlockedPageParameters {
  const search = window.location.search;
  const originalUrlMarker = '&url=';
  // Keep the raw suffix intact because the requested URL can contain its own '&' characters.
  const originalUrlIndex = search.indexOf(originalUrlMarker);
  if (originalUrlIndex < 0) {
    return { domain: '', originalUrl: null };
  }

  const prefix = search.slice(1, originalUrlIndex);
  const parameters = new URLSearchParams(prefix);
  const requestedDomain = parameters.get('domain') ?? '';
  const domain = normalizeDomain(requestedDomain);
  if (!domain || domain !== requestedDomain) {
    return { domain: '', originalUrl: null };
  }

  const rawOriginalUrl = search.slice(
    originalUrlIndex + originalUrlMarker.length,
  );
  const originalUrl = getOriginalUrl(
    rawOriginalUrl,
    parameters.get('format') === 'encoded',
  );
  return {
    domain,
    originalUrl: originalUrl ? validateOriginalUrl(originalUrl, domain) : null,
  };
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className: string,
  text: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tagName);
  element.className = className;
  element.textContent = text;
  return element;
}

const parameters = readPageParameters();
const heading = createElement('h1', 'panel__title', 'A little time away');
const domainLabel = createElement(
  'p',
  'panel__domain',
  parameters.domain || 'This site',
);
const message = createElement(
  'p',
  'panel__message',
  'Your pause is underway. This site will be available again soon.',
);
const countdown = createElement('p', 'panel__countdown', 'Checking the timer…');
countdown.setAttribute('role', 'timer');
countdown.setAttribute('aria-live', 'off');
const feedback = createElement('p', 'panel__feedback', '');
feedback.setAttribute('role', 'status');
const closeButton = createElement('button', 'panel__close', 'Close this tab');
closeButton.type = 'button';

app.append(heading, domainLabel, message, countdown, feedback, closeButton);

const originalUrl: string | null = parameters.originalUrl;
let returnAttemptInFlight = false;
let isReturning = false;
let currentDeadline: number | undefined;
let hasLoadedState = false;

async function closeCurrentTab(): Promise<void> {
  try {
    const currentTab = await chrome.tabs.getCurrent();
    if (currentTab?.id === undefined) {
      throw new Error('Could not identify the current tab.');
    }

    await chrome.tabs.remove(currentTab.id);
  } catch (error) {
    feedback.textContent =
      error instanceof Error ? error.message : 'Could not close this tab.';
  }
}

async function returnAfterReconciliation(): Promise<void> {
  if (returnAttemptInFlight || isReturning || !parameters.domain) {
    return;
  }

  if (!originalUrl) {
    feedback.textContent =
      'This return address could not be verified, so it was not opened.';
    return;
  }

  returnAttemptInFlight = true;
  countdown.textContent = 'Unblocking…';
  try {
    const response: unknown = await chrome.runtime.sendMessage({
      type: OVERLAY_MESSAGE_TYPES.reconcileBlocking,
    });
    if (
      typeof response !== 'object' ||
      response === null ||
      !('ok' in response) ||
      response.ok !== true
    ) {
      const error =
        typeof response === 'object' &&
        response !== null &&
        'error' in response &&
        typeof response.error === 'string'
          ? response.error
          : 'The site is not unblocked yet.';
      throw new Error(error);
    }

    const state = await readBlockingState();
    const deadline = state.blockedUntil[parameters.domain];
    currentDeadline = deadline;
    hasLoadedState = true;
    if (shouldDomainBeBlocked(deadline, Date.now())) {
      updateCountdown(deadline);
      return;
    }

    isReturning = true;
    window.location.replace(originalUrl);
  } catch (error) {
    feedback.textContent =
      error instanceof Error
        ? error.message
        : 'Could not confirm that the block has expired.';
  } finally {
    returnAttemptInFlight = false;
  }
}

function updateCountdown(deadline: number | undefined): void {
  if (!deadline || deadline <= Date.now()) {
    countdown.textContent = 'Unblocking…';
    void returnAfterReconciliation();
    return;
  }

  const remainingMs = deadline - Date.now();
  countdown.textContent = `You can return in ${formatSeconds(
    Math.ceil(remainingMs / 1000),
  )}.`;
}

async function refreshBlockState(): Promise<void> {
  if (!parameters.domain) {
    countdown.textContent = 'This block link is not valid.';
    feedback.textContent =
      'The requested site could not be verified. Close this tab to continue.';
    return;
  }

  try {
    const state = await readBlockingState();
    currentDeadline = state.blockedUntil[parameters.domain];
    hasLoadedState = true;
    updateCountdown(currentDeadline);
  } catch (error) {
    feedback.textContent =
      error instanceof Error
        ? error.message
        : 'Could not read the block timer.';
  }
}

closeButton.addEventListener('click', () => void closeCurrentTab());
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes[BLOCKED_UNTIL_KEY]) {
    void refreshBlockState();
  }
});

window.setInterval(() => {
  if (hasLoadedState) {
    updateCountdown(currentDeadline);
  }
}, 1000);
void refreshBlockState();
