import { isValidUnlockSentence, UNLOCK_DURATION_MS } from '../overlay/logic';
import {
  OVERLAY_MESSAGE_TYPES,
  type OverlayReply,
  type OverlayState,
} from '../overlay/messages';
import { TRACKING_SETTINGS_KEY } from '../settings/settings';
import { formatSeconds } from '../tracking/time';

const CONTENT_SCRIPT_GUARD = '__doomscrollBreakerContentScriptInitialized';
const OVERLAY_HOST_ID = 'doomscroll-breaker-overlay-host';

interface PageStateSnapshot {
  body: HTMLElement;
  bodyInert: boolean;
  bodyOverflow: string;
  documentOverflow: string;
  focusedElement: Element | null;
}

const contentGlobal = globalThis as typeof globalThis & {
  [CONTENT_SCRIPT_GUARD]?: boolean;
};

if (!contentGlobal[CONTENT_SCRIPT_GUARD]) {
  contentGlobal[CONTENT_SCRIPT_GUARD] = true;
  initializeContentScript();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

interface NavigationLike {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

function getNavigationApi(): NavigationLike | null {
  const candidate = (window as unknown as { navigation?: unknown }).navigation;
  if (
    isRecord(candidate) &&
    typeof candidate.addEventListener === 'function' &&
    typeof candidate.removeEventListener === 'function'
  ) {
    return candidate as unknown as NavigationLike;
  }
  return null;
}

function isContextInvalidatedError(error: unknown): boolean {
  if (!chrome.runtime?.id) {
    return true;
  }
  return (
    error instanceof Error &&
    /Extension context invalidated/i.test(error.message)
  );
}

function isOverlayState(value: unknown): value is OverlayState {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.domain === 'string' &&
    typeof value.secondsUsed === 'number' &&
    typeof value.dailyLimitMinutes === 'number' &&
    typeof value.blockDurationMinutes === 'number' &&
    (value.mode === 'sentence' || value.mode === 'hard') &&
    typeof value.isOverLimit === 'boolean' &&
    (value.unlockUntil === null || typeof value.unlockUntil === 'number')
  );
}

function isOverlayReply(value: unknown): value is OverlayReply {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.error === 'string' ||
    value.state === null ||
    value.state === undefined ||
    isOverlayState(value.state)
  );
}

function initializeContentScript(): void {
  let overlayHost: HTMLDivElement | null = null;
  let overlayRoot: ShadowRoot | null = null;
  let overlayMode: OverlayState['mode'] | null = null;
  let pageSnapshot: PageStateSnapshot | null = null;
  let usageLabel: HTMLParagraphElement | null = null;
  let blockButtonElement: HTMLButtonElement | null = null;
  let textInput: HTMLTextAreaElement | null = null;
  let validationMessage: HTMLParagraphElement | null = null;
  let unlockTimer: number | undefined;
  let navigationFallbackTimer: number | undefined;
  let waitingForBody = false;
  let cleanedUp = false;
  let lastUrl = location.href;
  const navigationApi = getNavigationApi();

  function pauseActiveMedia(): void {
    const mediaElements =
      document.querySelectorAll<HTMLMediaElement>('video, audio');
    for (const media of mediaElements) {
      if (!media.paused) {
        media.pause();
      }
    }
  }

  function handleMediaPlay(event: Event): void {
    if (overlayHost && event.target instanceof HTMLMediaElement) {
      event.target.pause();
    }
  }

  function handleDomContentLoaded(): void {
    waitingForBody = false;
    void requestOverlayState();
  }

  function stopNavigationFallbackTimer(): void {
    if (navigationFallbackTimer !== undefined) {
      window.clearTimeout(navigationFallbackTimer);
      navigationFallbackTimer = undefined;
    }
  }

  function cleanupContentScript(): void {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;

    if (unlockTimer !== undefined) {
      window.clearTimeout(unlockTimer);
      unlockTimer = undefined;
    }
    stopNavigationFallbackTimer();
    removeOverlay(false);

    chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
    chrome.storage.onChanged.removeListener(handleStorageChange);
    document.removeEventListener('keydown', handleDocumentKeydown, true);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    document.removeEventListener('DOMContentLoaded', handleDomContentLoaded);
    window.removeEventListener('popstate', checkForNavigation);
    window.removeEventListener('hashchange', checkForNavigation);
    navigationApi?.removeEventListener('navigatesuccess', checkForNavigation);
    navigationApi?.removeEventListener(
      'currententrychange',
      checkForNavigation,
    );
    contentGlobal[CONTENT_SCRIPT_GUARD] = false;
  }

  function reportVisibility(visible: boolean): void {
    if (cleanedUp || !chrome.runtime?.id) {
      cleanupContentScript();
      return;
    }

    void chrome.runtime
      .sendMessage({
        type: OVERLAY_MESSAGE_TYPES.visibility,
        visible,
      })
      .catch((error: unknown) => {
        if (isContextInvalidatedError(error)) {
          cleanupContentScript();
          return;
        }
        console.error('Could not update overlay tracking state.', error);
      });
  }

  function restorePageState(): void {
    if (!pageSnapshot) {
      return;
    }

    pageSnapshot.body.inert = pageSnapshot.bodyInert;
    pageSnapshot.body.style.overflow = pageSnapshot.bodyOverflow;
    document.documentElement.style.overflow = pageSnapshot.documentOverflow;

    const focusedElement = pageSnapshot.focusedElement;
    if (focusedElement instanceof HTMLElement && focusedElement.isConnected) {
      focusedElement.focus();
    }

    pageSnapshot = null;
  }

  function removeOverlay(notifyWorker: boolean): void {
    const wasVisible = overlayHost !== null;

    document.removeEventListener('play', handleMediaPlay, true);
    overlayHost?.remove();
    overlayHost = null;
    overlayRoot = null;
    overlayMode = null;
    usageLabel = null;
    blockButtonElement = null;
    textInput = null;
    validationMessage = null;
    restorePageState();

    if (notifyWorker && wasVisible) {
      reportVisibility(false);
    }
  }

  function updateOverlayDetails(state: OverlayState): void {
    if (usageLabel) {
      usageLabel.textContent =
        `Today's usage: ${formatSeconds(state.secondsUsed)} of ` +
        `${state.dailyLimitMinutes} minutes on ${state.domain}.`;
    }
    if (blockButtonElement) {
      const durationUnit =
        state.blockDurationMinutes === 1 ? 'minute' : 'minutes';
      blockButtonElement.textContent = `Block for ${state.blockDurationMinutes} ${durationUnit}`;
    }
  }

  function showError(message: string): void {
    if (validationMessage) {
      validationMessage.textContent = message;
    }
  }

  async function closeCurrentTab(): Promise<void> {
    if (cleanedUp || !chrome.runtime?.id) {
      cleanupContentScript();
      return;
    }

    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: OVERLAY_MESSAGE_TYPES.closeTab,
      });
      if (isRecord(response) && typeof response.error === 'string') {
        showError(response.error);
      }
    } catch (error) {
      if (isContextInvalidatedError(error)) {
        cleanupContentScript();
        return;
      }
      showError(
        error instanceof Error ? error.message : 'Could not close this tab.',
      );
    }
  }

  async function blockCurrentDomain(): Promise<void> {
    if (cleanedUp || !chrome.runtime?.id) {
      cleanupContentScript();
      return;
    }

    const blockButton = blockButtonElement;
    if (blockButton) {
      blockButton.disabled = true;
    }

    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: OVERLAY_MESSAGE_TYPES.block,
      });

      if (!isRecord(response)) {
        throw new Error('The extension returned an invalid block response.');
      }

      if (typeof response.error === 'string') {
        showError(response.error);
      } else if (response.ok !== true) {
        throw new Error('The extension could not start the site block.');
      }
    } catch (error) {
      if (isContextInvalidatedError(error)) {
        cleanupContentScript();
        return;
      }
      showError(
        error instanceof Error ? error.message : 'Could not block this site.',
      );
    } finally {
      if (blockButton?.isConnected) {
        blockButton.disabled = false;
      }
    }
  }

  async function submitUnlock(): Promise<void> {
    if (cleanedUp || !chrome.runtime?.id) {
      cleanupContentScript();
      return;
    }

    const sentence = textInput?.value ?? '';
    if (!isValidUnlockSentence(sentence)) {
      showError(
        'Please enter a unique sentence of at least 20 characters to continue.',
      );
      textInput?.focus();
      return;
    }

    const continueButton = overlayRoot?.querySelector<HTMLButtonElement>(
      '[data-action="continue"]',
    );
    if (continueButton) {
      continueButton.disabled = true;
    }
    showError('');

    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: OVERLAY_MESSAGE_TYPES.unlock,
        sentence,
      });

      if (!isOverlayReply(response)) {
        throw new Error('The extension returned an invalid unlock response.');
      }

      if (response.error) {
        showError(response.error);
        return;
      }

      applyOverlayState(response.state ?? null);
    } catch (error) {
      if (isContextInvalidatedError(error)) {
        cleanupContentScript();
        return;
      }
      showError(
        error instanceof Error
          ? error.message
          : 'Could not continue. Please try again.',
      );
    } finally {
      if (continueButton?.isConnected) {
        continueButton.disabled = false;
      }
    }
  }

  function trapFocus(event: KeyboardEvent): void {
    if (!overlayRoot) {
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    if (event.key !== 'Tab' || !overlayRoot) {
      return;
    }

    const focusableElements = Array.from(
      overlayRoot.querySelectorAll<HTMLElement>(
        'button:not([disabled]), textarea:not([disabled])',
      ),
    );
    if (focusableElements.length === 0) {
      event.preventDefault();
      return;
    }

    const first = focusableElements[0];
    const last = focusableElements[focusableElements.length - 1];
    const activeElement = overlayRoot.activeElement;

    if (
      event.shiftKey &&
      (activeElement === first || !overlayRoot.contains(activeElement))
    ) {
      event.preventDefault();
      last?.focus();
    } else if (
      !event.shiftKey &&
      (activeElement === last || !overlayRoot.contains(activeElement))
    ) {
      event.preventDefault();
      first?.focus();
    }
  }

  function createOverlay(state: OverlayState): void {
    const body = document.body;
    if (!body) {
      if (!waitingForBody) {
        waitingForBody = true;
        document.addEventListener('DOMContentLoaded', handleDomContentLoaded, {
          once: true,
        });
      }
      return;
    }

    pauseActiveMedia();
    document.addEventListener('play', handleMediaPlay, true);

    pageSnapshot = {
      body,
      bodyInert: body.inert,
      bodyOverflow: body.style.overflow,
      documentOverflow: document.documentElement.style.overflow,
      focusedElement: document.activeElement,
    };
    body.inert = true;
    body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    const host = document.createElement('div');
    host.id = OVERLAY_HOST_ID;
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial !important;
        position: fixed !important;
        inset: 0 !important;
        z-index: 2147483647 !important;
        display: block !important;
        isolation: isolate !important;
        color-scheme: light dark;
      }
      *, *::before, *::after { box-sizing: border-box; }
      .backdrop {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        overflow: auto;
        padding: 24px;
        background: rgb(20 30 24 / 58%);
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        color: #25352e;
      }
      .panel {
        width: min(100%, 480px);
        padding: 34px;
        border: 1px solid #e8e4da;
        border-radius: 22px;
        background: #fffdf8;
        box-shadow: 0 24px 80px rgb(0 0 0 / 24%);
      }
      .eyebrow {
        margin: 0 0 10px;
        color: #67816e;
        font-size: 11px;
        font-weight: 750;
        letter-spacing: .1em;
        text-transform: uppercase;
      }
      h1 {
        margin: 0;
        font-family: Georgia, "Times New Roman", serif;
        font-size: clamp(28px, 5vw, 36px);
        font-weight: 500;
        letter-spacing: -.04em;
        line-height: 1.1;
      }
      .copy, .usage {
        color: #68746d;
        font-size: 14px;
        line-height: 1.65;
      }
      .copy { margin: 14px 0; }
      .usage { margin: 0 0 20px; font-weight: 650; }
      label {
        display: block;
        margin-bottom: 7px;
        color: #36473d;
        font-size: 13px;
        font-weight: 700;
      }
      textarea {
        display: block;
        width: 100%;
        min-height: 104px;
        resize: vertical;
        padding: 12px;
        border: 1px solid #dcded5;
        border-radius: 10px;
        background: #fff;
        color: #25352e;
        font: inherit;
        font-size: 14px;
        line-height: 1.5;
      }
      textarea:focus, button:focus-visible {
        outline: 3px solid #a4c4a8;
        outline-offset: 2px;
      }
      .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
      button {
        min-height: 42px;
        padding: 0 15px;
        border: 0;
        border-radius: 10px;
        cursor: pointer;
        font: inherit;
        font-size: 13px;
        font-weight: 700;
      }
      button:disabled { cursor: wait; opacity: .65; }
      .continue { background: #42644e; color: #fff; }
      .block { background: #dce8dc; color: #344f3b; }
      .close { background: #e9eee5; color: #42644e; }
      .validation {
        min-height: 20px;
        margin: 8px 0 0;
        color: #9c3d35;
        font-size: 12px;
        line-height: 1.5;
      }
      @media (prefers-color-scheme: dark) {
        .backdrop { background: rgb(0 0 0 / 70%); }
        .panel { border-color: #39463d; background: #1d2821; color: #edf1ec; }
        .eyebrow { color: #a4c4a8; }
        .copy, .usage { color: #c1cbc2; }
        label { color: #e1e9e1; }
        textarea { border-color: #526055; background: #26332a; color: #f0f3ef; }
        .block { background: #3a5140; color: #e1e9e1; }
        .close { background: #34443a; color: #e1e9e1; }
      }
      @media (max-width: 520px) {
        .backdrop { padding: 14px; }
        .panel { padding: 25px 21px; }
      }
    `;

    const backdrop = document.createElement('div');
    backdrop.className = 'backdrop';
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'doomscroll-overlay-title');
    panel.tabIndex = -1;

    const eyebrow = document.createElement('p');
    eyebrow.className = 'eyebrow';
    eyebrow.textContent = 'A moment to pause';

    const title = document.createElement('h1');
    title.id = 'doomscroll-overlay-title';
    title.textContent = 'You’ve reached your time limit';

    const copy = document.createElement('p');
    copy.className = 'copy';
    copy.textContent =
      state.mode === 'sentence'
        ? 'Take a breath. You can close this tab, or choose a little more time with intention.'
        : 'Take a breath. Your daily limit has been reached. Close this tab for now.';

    const usage = document.createElement('p');
    usage.className = 'usage';
    usage.setAttribute('aria-live', 'polite');
    usageLabel = usage;

    panel.append(eyebrow, title, copy, usage);

    if (state.mode === 'sentence') {
      const label = document.createElement('label');
      label.htmlFor = 'doomscroll-reflection';
      label.textContent = 'Write a short sentence to continue';

      const form = document.createElement('form');
      const textarea = document.createElement('textarea');
      textarea.id = 'doomscroll-reflection';
      textarea.name = 'reflection';
      textarea.autocomplete = 'off';
      textarea.setAttribute('aria-describedby', 'doomscroll-validation');
      textInput = textarea;

      const validation = document.createElement('p');
      validation.className = 'validation';
      validation.id = 'doomscroll-validation';
      validation.setAttribute('role', 'alert');
      validationMessage = validation;

      const actions = document.createElement('div');
      actions.className = 'actions';

      const continueButton = document.createElement('button');
      continueButton.className = 'continue';
      continueButton.dataset.action = 'continue';
      continueButton.type = 'submit';
      continueButton.textContent = 'Continue for 5 minutes';

      const closeButton = document.createElement('button');
      closeButton.className = 'close';
      closeButton.type = 'button';
      closeButton.textContent = 'Close this tab';
      closeButton.addEventListener('click', () => void closeCurrentTab());

      const blockButton = document.createElement('button');
      blockButton.className = 'block';
      blockButton.dataset.action = 'block';
      blockButton.type = 'button';
      blockButton.addEventListener('click', () => void blockCurrentDomain());
      blockButtonElement = blockButton;

      actions.append(continueButton, blockButton, closeButton);
      form.append(label, textarea, validation, actions);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        void submitUnlock();
      });
      panel.append(form);
    } else {
      const actions = document.createElement('div');
      actions.className = 'actions';

      const closeButton = document.createElement('button');
      closeButton.className = 'close';
      closeButton.type = 'button';
      closeButton.textContent = 'Close this tab';
      closeButton.addEventListener('click', () => void closeCurrentTab());
      actions.append(closeButton);
      const validation = document.createElement('p');
      validation.className = 'validation';
      validation.setAttribute('role', 'alert');
      validationMessage = validation;
      panel.append(actions, validation);
    }

    updateOverlayDetails(state);

    backdrop.append(panel);
    shadow.append(style, backdrop);
    document.documentElement.append(host);
    overlayHost = host;
    overlayRoot = shadow;
    overlayMode = state.mode;
    const keyboardHandler: EventListener = (event) => {
      if (event instanceof KeyboardEvent) {
        trapFocus(event);
      }
    };
    shadow.addEventListener('keydown', keyboardHandler, true);
    shadow.addEventListener('keydown', (event) => event.stopPropagation());
    for (const eventType of [
      'click',
      'dblclick',
      'pointerdown',
      'pointerup',
      'mousedown',
      'mouseup',
      'touchstart',
      'touchmove',
      'wheel',
      'contextmenu',
    ]) {
      shadow.addEventListener(eventType, (event) => event.stopPropagation());
    }

    const initialFocus = textInput ?? panel.querySelector('button');
    if (initialFocus instanceof HTMLElement) {
      initialFocus.focus();
    } else {
      panel.focus();
    }

    reportVisibility(true);
  }

  function showOverlay(state: OverlayState): void {
    if (overlayHost && overlayMode === state.mode) {
      updateOverlayDetails(state);
      return;
    }

    if (overlayHost) {
      removeOverlay(false);
    }

    createOverlay(state);
  }

  function applyOverlayState(state: OverlayState | null): void {
    if (cleanedUp) {
      return;
    }

    if (unlockTimer !== undefined) {
      window.clearTimeout(unlockTimer);
      unlockTimer = undefined;
    }

    if (state?.unlockUntil && state.unlockUntil > Date.now()) {
      const remaining = Math.min(
        state.unlockUntil - Date.now(),
        UNLOCK_DURATION_MS,
      );
      unlockTimer = window.setTimeout(() => {
        void requestOverlayState();
      }, remaining + 25);
    }

    if (state?.isOverLimit) {
      showOverlay(state);
    } else {
      removeOverlay(true);
    }
  }

  async function requestOverlayState(): Promise<void> {
    if (cleanedUp || !chrome.runtime?.id) {
      cleanupContentScript();
      return;
    }

    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: OVERLAY_MESSAGE_TYPES.getState,
      });

      if (!isOverlayReply(response)) {
        throw new Error('The extension returned an invalid overlay state.');
      }

      if (response.error) {
        throw new Error(response.error);
      }

      applyOverlayState(response.state ?? null);
    } catch (error) {
      if (isContextInvalidatedError(error)) {
        cleanupContentScript();
        return;
      }
      console.error('Could not check the current site limit.', error);
    }
  }

  function checkForNavigation(): void {
    if (cleanedUp || location.href === lastUrl) {
      return;
    }

    lastUrl = location.href;
    void requestOverlayState();
  }

  function handleRuntimeMessage(message: unknown): void {
    if (!isRecord(message) || message.type !== OVERLAY_MESSAGE_TYPES.state) {
      return;
    }

    if (message.state === null) {
      applyOverlayState(null);
    } else if (isOverlayState(message.state)) {
      applyOverlayState(message.state);
    }
  }

  function handleStorageChange(
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void {
    if (areaName === 'local' && changes[TRACKING_SETTINGS_KEY]) {
      void requestOverlayState();
    }
  }

  function handleDocumentKeydown(event: Event): void {
    if (event instanceof KeyboardEvent && overlayRoot) {
      trapFocus(event);
    }
  }

  function scheduleNavigationFallbackPoll(): void {
    if (cleanedUp || navigationApi || document.hidden) {
      return;
    }

    stopNavigationFallbackTimer();
    navigationFallbackTimer = window.setTimeout(() => {
      navigationFallbackTimer = undefined;
      checkForNavigation();
      scheduleNavigationFallbackPoll();
    }, 1000);
  }

  function handleVisibilityChange(): void {
    if (document.visibilityState === 'visible') {
      checkForNavigation();
      void requestOverlayState();
      scheduleNavigationFallbackPoll();
    } else {
      stopNavigationFallbackTimer();
    }
  }

  chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  chrome.storage.onChanged.addListener(handleStorageChange);

  document.addEventListener('keydown', handleDocumentKeydown, true);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('popstate', checkForNavigation);
  window.addEventListener('hashchange', checkForNavigation);
  if (navigationApi) {
    navigationApi.addEventListener('navigatesuccess', checkForNavigation);
    navigationApi.addEventListener('currententrychange', checkForNavigation);
  } else {
    scheduleNavigationFallbackPoll();
  }

  void requestOverlayState();
}
