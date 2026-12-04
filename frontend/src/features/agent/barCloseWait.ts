import type { KlineInterval } from '../../contracts/types';
import { INTERVAL_SECONDS } from '../../components/charts/klineReplayModel';

/*
 * Wait-for-close countdown. The forming bar's own open time is the phase anchor, so the countdown stays right for
 * bars that do not open on epoch multiples (a futures session that opens at 18:00 ET, 4h bars anchored to the
 * session) and for any local time zone: only the difference between two instants and the bar length matter.
 */

/**
 * Seconds (1..step) until the bar that contains `nowMs` closes upstream; null without an anchor.
 * `dataLagSeconds` is the feed's publication delay (`data_lag_seconds`): a 10-minute delayed source closes its bar
 * `lag` seconds of wall time later, so the phase is measured on the feed clock `nowMs - lag`.
 */
export function secondsUntilBarCloses(nowMs: number, openTimeSec: number | null | undefined, interval: KlineInterval, dataLagSeconds = 0): number | null {
  if (openTimeSec == null || !Number.isFinite(openTimeSec) || !Number.isFinite(nowMs)) return null;
  const step = INTERVAL_SECONDS[interval];
  const lag = Number.isFinite(dataLagSeconds) && dataLagSeconds > 0 ? dataLagSeconds : 0;
  const elapsed = Math.floor((nowMs - lag * 1000) / 1000) - Math.floor(openTimeSec);
  const phase = ((elapsed % step) + step) % step;
  return step - phase;
}

/** Anchor for the countdown: the forming bar's open, else the bar after the newest closed one. */
export function countdownAnchor(formingOpen: number | null | undefined, latestClosedOpen: number | null | undefined, interval: KlineInterval): number | null {
  if (formingOpen != null) return formingOpen;
  if (latestClosedOpen != null) return latestClosedOpen + INTERVAL_SECONDS[interval];
  return null;
}

/** Server clock minus local clock, measured when a preview arrives; corrects a drifting local clock. */
export function clockSkewMs(serverNowMs: number | null | undefined, localNowMs: number): number {
  return serverNowMs != null && Number.isFinite(serverNowMs) ? serverNowMs - localNowMs : 0;
}

/** "MM:SS" (or "H:MM:SS" from one hour up); negative values clamp to 00:00. */
export function formatCountdown(seconds: number | null): string {
  if (seconds === null) return '--:--';
  const s = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(s / 3600), minutes = Math.floor((s % 3600) / 60), rest = s % 60;
  const mm = String(minutes).padStart(2, '0'), ss = String(rest).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** After the deadline the next closed bar must appear within this many polls (2 s apart) or the wait fails visibly. */
export const CLOSE_POLL_MS = 2000;
export const CLOSE_POLL_LIMIT = 30;

/** True once the cache reports a closed bar newer than the one seen when the wait started. */
export function newBarClosed(baselineClosedOpen: number | null, latestClosedOpen: number | null | undefined): boolean {
  if (latestClosedOpen == null) return false;
  return baselineClosedOpen === null || latestClosedOpen > baselineClosedOpen;
}
