export const OVERLAY_MESSAGE_TYPES = {
  getState: 'doomscroll:get-overlay-state',
  state: 'doomscroll:overlay-state',
  unlock: 'doomscroll:unlock',
  block: 'doomscroll:block-domain',
  visibility: 'doomscroll:overlay-visibility',
  closeTab: 'doomscroll:close-tab',
  reconcileBlocking: 'doomscroll:reconcile-blocking',
} as const;

export type OverlayMode = 'sentence' | 'hard';

export interface OverlayState {
  domain: string;
  secondsUsed: number;
  dailyLimitMinutes: number;
  blockDurationMinutes: number;
  mode: OverlayMode;
  isOverLimit: boolean;
  unlockUntil: number | null;
}

export interface OverlayStateMessage {
  type: typeof OVERLAY_MESSAGE_TYPES.state;
  state: OverlayState | null;
}

export interface OverlayReply {
  state?: OverlayState | null;
  error?: string;
}
