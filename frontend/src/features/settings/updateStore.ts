import { useEffect, useSyncExternalStore } from 'react';
import { api, APIRequestError } from '../../contracts/api';
import type { UpdateApplyResult, UpdateState, UpdateStatus } from '../../contracts/types';
import { errorText } from '../stocks/lib/format';

/**
 * Single client-side source of truth for the self-updater: the sidebar badge, the settings
 * "软件更新" panel and the restart handover all read this store, and every API call that returns
 * an UpdateStatus publishes it here. The handover lives here (not in the panel) so switching
 * settings tabs or pages mid-restart neither stops the health probe nor loses the reload.
 */

export type HandoverPhase = 'waiting' | 'online' | 'rolled_back' | 'timeout';
/** What the last /health probe saw: the old engine, nothing, or a new engine instance. */
export type EngineObservation = 'old' | 'down' | 'new';

export interface Handover {
  phase: HandoverPhase;
  targetVersion: string;
  oldInstanceId: string;
  startedAt: number;
  elapsedMs: number;
  observed: EngineObservation;
  /** Version reported by the engine instance that came up (target on success, the old one on rollback). */
  onlineVersion: string | null;
}

export interface UpdateSnapshot {
  status: UpdateStatus | null;
  /** At least one status request has settled. */
  loaded: boolean;
  /** Last refresh failure; null once a later refresh succeeds. */
  error: string | null;
  /** The engine has no updater API (older build or a test stub answered 404/405/501). */
  unsupported: boolean;
  handover: Handover | null;
  /** The engine behind this page restarted into another version (e.g. idle auto-update): reload for the new UI. */
  reloadSuggested: boolean;
}

const BACKGROUND_MS = 5 * 60_000;
const BACKGROUND_BUSY_MS = 10_000;
const VIEWING_MS = 15_000;
const VIEWING_BUSY_MS = 1_000;
const RESUME_STALE_MS = 30_000;
export const HANDOVER_PROBE_MS = 400;
export const HANDOVER_TIMEOUT_MS = 25_000;
const PROBE_TIMEOUT_MS = 1_500;
const RELOAD_DELAY_MS = 900;
const OUTCOME_RETRIES = 6;

const busyStates: ReadonlySet<UpdateState> = new Set<UpdateState>(['CHECKING', 'DOWNLOADING', 'VERIFYING', 'APPLYING']);
export const isBusyState = (state: UpdateState | undefined) => state !== undefined && busyStates.has(state);

/** One-shot settings deep link: `?tab=update#settings` opens that tab, then SettingsPage drops the parameter. */
export const SETTINGS_TAB_PARAM = 'tab';

let snapshot: UpdateSnapshot = { status: null, loaded: false, error: null, unsupported: false, handover: null, reloadSuggested: false };
const listeners = new Set<() => void>();

function emit(patch: Partial<UpdateSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  for (const listener of [...listeners]) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const getSnapshot = () => snapshot;

/** Engine instance that served this page; a later status from another instance and version means the UI is stale. */
let boot: { id: string; version: string } | null = null;
/** Bumped by every publish so a GET issued before a mutation cannot overwrite the mutation's newer result. */
let revision = 0;

export function publishUpdateStatus(status: UpdateStatus) {
  revision += 1;
  boot ??= { id: status.instance_id, version: status.current_version };
  const restarted = boot.id !== '' && status.instance_id !== boot.id && status.current_version !== boot.version;
  emit({ status, loaded: true, error: null, unsupported: false, reloadSuggested: snapshot.reloadSuggested || restarted });
  schedule();
}

const unsupportedStatus = new Set([404, 405, 501]);

let pending: { promise: Promise<UpdateStatus | null>; controller: AbortController } | null = null;
let lastFetchAt = 0;

/** Re-reads the status now (deduplicated). Failures never throw: they land in `snapshot.error` / `unsupported`. */
export function refreshUpdateStatus(): Promise<UpdateStatus | null> {
  if (pending) return pending.promise;
  const controller = new AbortController();
  const issuedAt = revision;
  lastFetchAt = Date.now();
  const promise = api.getUpdateStatus(controller.signal).then(
    (status) => {
      if (controller.signal.aborted) return null;
      if (revision !== issuedAt) return snapshot.status;
      publishUpdateStatus(status);
      return status;
    },
    (error: unknown) => {
      if (controller.signal.aborted) return null;
      const unsupported = error instanceof APIRequestError && unsupportedStatus.has(error.status);
      emit({ loaded: true, error: unsupported ? null : errorText(error), unsupported });
      schedule();
      return null;
    },
  ).finally(() => { if (pending?.controller === controller) pending = null; });
  pending = { promise, controller };
  return promise;
}

function abortRefresh() {
  pending?.controller.abort();
  pending = null;
}

// ---- polling cadence -------------------------------------------------------------------------

let started = 0;
let viewers = 0;
let timer: number | undefined;

function nextDelay(): number | null {
  if (started === 0 || snapshot.handover || snapshot.unsupported) return null;
  const busy = isBusyState(snapshot.status?.state);
  if (viewers > 0) return busy ? VIEWING_BUSY_MS : VIEWING_MS;
  return busy ? BACKGROUND_BUSY_MS : BACKGROUND_MS;
}

function schedule() {
  window.clearTimeout(timer);
  timer = undefined;
  const delay = nextDelay();
  if (delay !== null) timer = window.setTimeout(tick, delay);
}

function tick() {
  timer = undefined;
  // A hidden tab only keeps polling while someone is watching a download on the settings panel.
  if (document.visibilityState === 'hidden' && viewers === 0) { schedule(); return; }
  void refreshUpdateStatus();
}

function onVisibility() {
  if (document.visibilityState === 'visible' && !snapshot.handover && !snapshot.unsupported && Date.now() - lastFetchAt > RESUME_STALE_MS) {
    void refreshUpdateStatus();
  }
}

/** Starts the low-frequency background sync for the app shell; returns the stop function. */
export function startUpdateSync() {
  started += 1;
  if (started === 1) {
    document.addEventListener('visibilitychange', onVisibility);
    if (!snapshot.handover) void refreshUpdateStatus();
  }
  return () => {
    started -= 1;
    if (started > 0) return;
    document.removeEventListener('visibilitychange', onVisibility);
    window.clearTimeout(timer);
    timer = undefined;
    abortRefresh();
  };
}

/** Reads the shared snapshot (sidebar badge and other passive readers). */
export function useUpdateSnapshot() {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/**
 * The visible update panel: refreshes on mount and polls every second while a check / download /
 * verification runs, every 15 s otherwise; background cadence resumes on unmount.
 */
export function useLiveUpdateSnapshot() {
  useEffect(() => {
    viewers += 1;
    if (!snapshot.handover) void refreshUpdateStatus();
    return () => { viewers -= 1; schedule(); };
  }, []);
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** The sidebar badge state; errors and unsupported engines read as "no update". */
export type UpdateBadge = { kind: 'ready' | 'available'; version: string } | { kind: 'restarting'; version: string } | null;
export function updateBadge(s: UpdateSnapshot): UpdateBadge {
  if (s.handover?.phase === 'waiting' || s.handover?.phase === 'online') return { kind: 'restarting', version: s.handover.targetVersion };
  if (!s.status || s.error || s.unsupported) return null;
  const version = s.status.available?.version ?? '';
  if (s.status.state === 'READY_TO_RESTART') return { kind: 'ready', version };
  if (s.status.state === 'AVAILABLE') return { kind: 'available', version };
  return null;
}

// ---- restart handover ------------------------------------------------------------------------

let handoverRun = 0;
const sleep = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });
const sameVersion = (a: string, b: string) => a.trim().replace(/^v/i, '') === b.trim().replace(/^v/i, '');

function patchHandover(run: number, patch: Partial<Handover>) {
  if (run !== handoverRun || !snapshot.handover) return;
  emit({ handover: { ...snapshot.handover, ...patch } });
}

async function probeHealth() {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    return await api.getHealth(controller.signal);
  } catch {
    return null; // the engine is restarting: connection refused, proxy 502 or a probe timeout
  } finally {
    window.clearTimeout(timeout);
  }
}

/** After a rollback, wait briefly for the watchdog's outcome to reach the status, then let the banner speak. */
async function settleRollback(run: number, onlineVersion: string) {
  for (let attempt = 0; attempt < OUTCOME_RETRIES && run === handoverRun; attempt += 1) {
    const status = await refreshUpdateStatus();
    if (run !== handoverRun) return;
    const kind = status?.last_outcome.kind;
    if (kind === 'ROLLED_BACK' || kind === 'FAILED') {
      handoverRun += 1;
      emit({ handover: null });
      schedule();
      return;
    }
    await sleep(1_000);
  }
  if (run !== handoverRun) return;
  handoverRun += 1;
  emit({
    handover: null,
    error: `引擎当前运行版本为 ${onlineVersion}（未切换至目标版本），未能读取到详细回退记录。`,
  });
  schedule();
}

/**
 * Follows `POST /settings/update/apply` → 202: probes /health every 400 ms until a different engine
 * instance answers. The target version reloads the page; any other version means the watchdog rolled
 * back, so the status is re-read once and the rollback reason shown. Gives up after 25 s.
 */
export async function beginHandover(result: Pick<UpdateApplyResult, 'target_version' | 'old_instance_id'>) {
  handoverRun += 1;
  const run = handoverRun;
  abortRefresh();
  window.clearTimeout(timer);
  timer = undefined;
  const startedAt = Date.now();
  emit({ handover: { phase: 'waiting', targetVersion: result.target_version, oldInstanceId: result.old_instance_id, startedAt, elapsedMs: 0, observed: 'old', onlineVersion: null } });

  while (run === handoverRun) {
    const health = await probeHealth();
    if (run !== handoverRun) return;
    const elapsedMs = Date.now() - startedAt;
    const fresh = health !== null && health.status === 'ok' && health.instance_id !== '' && health.instance_id !== result.old_instance_id;
    if (fresh) {
      if (sameVersion(health.version, result.target_version)) {
        patchHandover(run, { phase: 'online', observed: 'new', elapsedMs, onlineVersion: health.version });
        window.setTimeout(() => { if (run === handoverRun) window.location.reload(); }, RELOAD_DELAY_MS);
      } else {
        patchHandover(run, { phase: 'rolled_back', observed: 'new', elapsedMs, onlineVersion: health.version });
        await settleRollback(run, health.version);
      }
      return;
    }
    const observed: EngineObservation = health && health.instance_id === result.old_instance_id ? 'old' : 'down';
    if (elapsedMs >= HANDOVER_TIMEOUT_MS) {
      patchHandover(run, { phase: 'timeout', observed, elapsedMs });
      void refreshUpdateStatus();
      return;
    }
    patchHandover(run, { observed, elapsedMs });
    await sleep(HANDOVER_PROBE_MS);
  }
}

/** Dismisses a finished (rolled back / timed out) handover and resumes status polling. */
export function clearHandover() {
  handoverRun += 1;
  emit({ handover: null });
  void refreshUpdateStatus();
}
