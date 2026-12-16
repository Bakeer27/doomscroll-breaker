export const TRACKING_MESSAGE_TYPES = {
  pause: 'doomscroll:pause-tracking',
  resume: 'doomscroll:resume-tracking',
  reconcile: 'doomscroll:reconcile-tracking',
} as const;

export interface TrackingPauseReply {
  pausedUntil: number | null;
  error?: string;
}
