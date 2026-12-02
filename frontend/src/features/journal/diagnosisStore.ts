import { useRef, useSyncExternalStore } from 'react';
import { api } from '../../contracts/api';
import type {
  DailyReview, DailyReviewInput, DayDiagnosisJob, DiagnoseDayResponse, DiagnoseSection, DiagnosisJobState, TradeAIDraft,
} from '../../contracts/types';
import { contentHash, mergeAI, pendingKeys, stableStringify } from './aiMerge';
import { describeError, isAbort } from './labels';
import { closeLiveStream, openLiveStream } from './liveStream';

/*
 * Journal AI diagnosis store: one module-level singleton for the whole SPA lifetime.
 *
 * It is the single source of truth for every day's review draft (`draftCache`), dismissed AI suggestions,
 * the week strip's pending-AI dots and the per-day diagnosis runs. A run is keyed by `${workbookId}:${day}`,
 * owns its own AbortController and is never tied to a mounted component: leaving the journal (or the day)
 * keeps the requests running, and every chapter that lands is merged into that day's draft even when no
 * DayView shows it. Components read it through `useSyncExternalStore`.
 */

export type SectionStatus = 'pending' | 'done' | 'error' | 'cancelled';

export interface AIRun {
  /** Null for a run adopted from the server after a reload: this tab holds no request to abort. */
  controller: AbortController | null;
  jobId: string | null;
  cancelling?: boolean;
  /** True while ?async=1 start requests are still in flight; polls cannot finalize an unacknowledged launch. */
  launching?: boolean;
  /** Latest dispatched poll sequence at the moment launch ACKs completed; earlier in-flight polls cannot finalize this run. */
  ackPollSeq?: number;
  started: number;
  sections: Partial<Record<DiagnoseSection, SectionStatus>>;
  /** True when the run is tracked by polling the server job list (F5 reconnect). */
  remote: boolean;
}

export type DayNotice = { tone: 'ok' | 'error' | 'info'; text: string; stale?: boolean };

export interface DraftState {
  key: string;
  dirty: boolean;
  value: DailyReviewInput;
  /** Server revision this draft was branched from; sent as expected_revision so a stale draft can never overwrite a newer save. */
  baseRevision: number;
}

export interface DayDiagnosisEntry {
  key: string;
  workbookId: string;
  day: string;
  run: AIRun | null;
  /** Chapter outputs that landed in this session (newest last, unique by run_id). */
  outputs: readonly DiagnoseDayResponse[];
  /** Completion notice produced while the day was not on screen; consumed once by DayView. */
  lastNotice: DayNotice | null;
  /** Draft snapshot taken right before the diagnosis, for "undo AI fill". */
  undo: DailyReviewInput | null;
}

export interface PriorDependency {
  day: string;
  running: boolean;
  /** Unsaved edits or unconfirmed violet AI drafts. */
  unsaved: boolean;
}

export const DIAGNOSE_SECTIONS: readonly DiagnoseSection[] = ['OVERVIEW_CONCLUSION', 'EXECUTION_DISCIPLINE', 'KEY_TRADES'];
export const SECTION_LABEL: Record<DiagnoseSection, string> = { ALL: '全部', OVERVIEW_CONCLUSION: '总览 · 结论', EXECUTION_DISCIPLINE: '执行 · 纪律', KEY_TRADES: '关键交易' };
/** Prior days further back than this are not considered a dependency of a diagnosis. */
const PRIOR_WINDOW_DAYS = 30;
const POLL_MS = 1500;
/** Consecutive failed job-list polls before adopted runs are given up with a visible error. */
const POLL_GIVE_UP = 5;

export const dayKey = (workbookId: string, day: string) => `${workbookId}:${day}`;
export const tradeDraftId = (draft: TradeAIDraft) => `trade:${draft.trade_id}:${contentHash(draft)}`;
/** Key-order independent: the server sorts map keys, local edits do not. */
export const sameInput = (a: DailyReviewInput, b: DailyReviewInput) => stableStringify(a) === stableStringify(b);

export const inputOf = (review: DailyReview): DailyReviewInput => ({
  overview: review.overview, reference: review.reference, execution: review.execution, scratchpad: review.scratchpad,
  conclusion: {
    ...review.conclusion,
    worked_items: review.conclusion.worked_items ?? [], didnt_items: review.conclusion.didnt_items ?? [], reflection_prompts: review.conclusion.reflection_prompts ?? [],
  },
  ai_provenance: review.ai_provenance ?? {},
});

/* ---------------------------------------------------------------- state */

const drafts = new Map<string, DraftState>();
const baselines = new Map<string, { value: DailyReviewInput; revision: number }>();
const dismissedCache = new Map<string, Set<string>>();
const aiPendingDays = new Map<string, boolean>();
const entries = new Map<string, DayDiagnosisEntry>();
/** Days currently rendered by a DayView; those compute their own exact pending-AI flag. */
const mountedDays = new Set<string>();
/** Serialises background merges per day so concurrent chapters never fetch the baseline twice or drop an update. */
const mergeQueue = new Map<string, Promise<void>>();
const finalizing = new Set<string>();
const cancelPromises = new Map<string, Promise<boolean>>();
const cancelKeyOf = (key: string, jobId: string | null) => jobId || key;

function makeJobId(): string {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '')
    : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  return `job_${rand}`;
}

const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version += 1;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const splitKey = (key: string) => {
  const at = key.lastIndexOf(':');
  return { workbookId: key.slice(0, at), day: key.slice(at + 1) };
};

/* ---------------------------------------------------------------- drafts */

export const getDraft = (key: string) => drafts.get(key) ?? null;

export function putDraft(key: string, draft: DraftState | null) {
  if (draft) drafts.set(key, draft); else drafts.delete(key);
  emit();
}

/** Raw functional update; returning the same object is a no-op. */
export function editDraft(key: string, change: (current: DraftState | null) => DraftState | null) {
  const current = drafts.get(key) ?? null;
  const next = change(current);
  if (next === current) return;
  putDraft(key, next);
}

/** The server state this day's dirty flag is measured against (DayView's loaded review). */
export function setBaseline(key: string, review: DailyReview) {
  baselines.set(key, { value: inputOf(review), revision: review.revision });
}

/** A clean draft follows the server; a dirty one keeps the revision it was first branched from. */
export function updateDraft(key: string, change: (value: DailyReviewInput) => DailyReviewInput) {
  editDraft(key, (current) => {
    if (!current) return current;
    const value = change(current.value);
    const baseline = baselines.get(key);
    const dirty = !baseline || !sameInput(value, baseline.value);
    return { key, value, dirty, baseRevision: dirty ? current.baseRevision : baseline?.revision ?? current.baseRevision };
  });
}

/** On leaving a day, a clean draft is dropped so the next visit starts from the server again. */
export function releaseDraft(key: string) {
  const current = drafts.get(key);
  if (current && !current.dirty) {
    drafts.delete(key);
    baselines.delete(key);
    emit();
  }
}

export const getDismissed = (key: string) => dismissedCache.get(key);
export function setDismissed(key: string, value: Set<string>) { dismissedCache.set(key, value); }

export function setAIPending(key: string, flag: boolean) {
  if ((aiPendingDays.get(key) ?? false) === flag) return;
  aiPendingDays.set(key, flag);
  emit();
}

export function mountDay(key: string) { mountedDays.add(key); }
export function unmountDay(key: string) { mountedDays.delete(key); }

/** Off-screen approximation of the violet dot: pending draft fields or any not-dismissed trade draft. */
function refreshPendingOffscreen(key: string) {
  if (mountedDays.has(key)) return;
  const draft = drafts.get(key);
  const dismissed = dismissedCache.get(key);
  const tradeDrafts = (entries.get(key)?.outputs ?? []).some((output) => (output.trade_drafts ?? []).some((entry) => !dismissed?.has(tradeDraftId(entry))));
  setAIPending(key, Boolean(draft && pendingKeys(draft.value).length > 0) || tradeDrafts);
}

/**
 * Merges one AI output into the day's draft whether or not the day is on screen. Without a draft the
 * latest server review becomes the baseline first, so `baseRevision` and handwritten content are kept.
 */
function landOutput(workbookId: string, day: string, output: DiagnoseDayResponse, runId: string, known?: DailyReview): Promise<void> {
  const key = dayKey(workbookId, day);
  const previous = mergeQueue.get(key) ?? Promise.resolve();
  const task = previous.then(async () => {
    if (!drafts.has(key)) {
      const review = known ?? await api.getDailyReview(workbookId, day);
      if (review.workbook_id !== workbookId || review.trading_day !== day) throw new Error('读取结果不属于当前工作表和日期。');
      // A DayView may have loaded the day meanwhile; its draft wins over this fresh baseline.
      if (!drafts.has(key)) {
        setBaseline(key, review);
        drafts.set(key, { key, dirty: false, value: inputOf(review), baseRevision: review.revision });
      }
    }
    updateDraft(key, (value) => mergeAI(value, output, runId));
    refreshPendingOffscreen(key);
  });
  const settled = task.then(() => undefined, () => undefined);
  mergeQueue.set(key, settled);
  void settled.then(() => { if (mergeQueue.get(key) === settled) mergeQueue.delete(key); });
  return task;
}

/* ---------------------------------------------------------------- entries */

export const getEntry = (key: string) => entries.get(key) ?? null;

function patchEntry(key: string, patch: Partial<DayDiagnosisEntry> | ((entry: DayDiagnosisEntry) => Partial<DayDiagnosisEntry> | null)) {
  const { workbookId, day } = splitKey(key);
  const current = entries.get(key) ?? { key, workbookId, day, run: null, outputs: [], lastNotice: null, undo: null };
  const change = typeof patch === 'function' ? patch(current) : patch;
  if (!change) return;
  const next = { ...current, ...change };
  entries.set(key, next);
  // The live ticker exists exactly while the day has a run: no run, no connection and no buffered text.
  if (next.run && !current.run) openLiveStream(key, workbookId, day);
  else if (!next.run && current.run) closeLiveStream(key);
  emit();
}

function addOutput(key: string, output: DiagnoseDayResponse) {
  patchEntry(key, (entry) => ({ outputs: [...entry.outputs.filter((item) => item.run_id !== output.run_id), output] }));
}

export function setUndo(key: string, undo: DailyReviewInput | null) {
  if ((entries.get(key)?.undo ?? null) === undo) return;
  patchEntry(key, { undo });
}

/** Clears a delivered completion notice (only if it is still the one that was shown). */
export function consumeNotice(key: string, notice: DayNotice) {
  patchEntry(key, (entry) => entry.lastNotice === notice ? { lastNotice: null } : null);
}

function completionNotice(total: number, done: number, seconds: number, failed: string[], cancelled: boolean): DayNotice {
  if (done === 0) {
    return cancelled && failed.length === 0
      ? { tone: 'info', text: `已取消 AI 诊断（用时 ${seconds}s）。` }
      : { tone: 'error', text: failed.join('；') || `AI 诊断未产出任何章节（用时 ${seconds}s）。` };
  }
  return {
    tone: failed.length ? 'error' : 'info',
    text: `AI 诊断完成 ${done}/${total} 章（用时 ${seconds}s）：空白字段已填入紫色「AI 草稿」，已有手写内容的字段只在下方给出对比建议，尚未保存。${cancelled ? '部分章节已取消。' : ''}${failed.length ? ` 失败：${failed.join('；')}` : ''}`,
  };
}

/** Chapters run in parallel; each result merges as it lands. Returns false when this day already runs. */
export function startDiagnosis({ workbookId, day, sections = DIAGNOSE_SECTIONS, useSearch, undo }: {
  workbookId: string; day: string; sections?: readonly DiagnoseSection[]; useSearch: boolean; undo: DailyReviewInput | null;
}): boolean {
  const key = dayKey(workbookId, day);
  if (entries.get(key)?.run) return false;
  const jobId = makeJobId();
  const hasOtherLocalRun = [...entries.values()].some((e) => e.run && !e.run.remote);
  if (hasOtherLocalRun) {
    // Browsers cap HTTP/1.1 to 6 sockets per origin. Firing parallel days via detached ?async=1
    // keeps sockets free for navigation and live SSE while Go runs all chapters concurrently.
    const run: AIRun = { controller: null, jobId, launching: true, started: Date.now(), sections: Object.fromEntries(sections.map((section) => [section, 'pending'])), remote: true };
    patchEntry(key, { run, lastNotice: null, undo });
    void Promise.all(sections.map((section) =>
      api.startDayDiagnosisAsync({ job_id: jobId, workbook_id: workbookId, trading_day: day, section, ...(useSearch ? { use_external_search: true } : {}) })
    )).then(() => {
      patchEntry(key, (entry) => entry.run?.jobId === jobId
        ? { run: { ...entry.run, launching: false, ackPollSeq: pollDispatchedSeq } }
        : null);
      schedulePoll();
    }, async (reason: unknown) => {
      const pendingCancel = cancelPromises.get(cancelKeyOf(key, jobId));
      const cancelOk = pendingCancel ? await pendingCancel : false;
      const is499 = reason instanceof Error && 'status' in reason && (reason as { status?: number }).status === 499;
      if (cancelOk || is499) {
        patchEntry(key, (entry) => entry.run?.jobId === jobId ? { run: null, lastNotice: completionNotice(sections.length, 0, 0, [], true), undo: null } : null);
        return;
      }
      patchEntry(key, (entry) => entry.run?.jobId === jobId ? { run: null, lastNotice: { tone: 'error', text: describeError(reason, 'AI 诊断') }, undo: null } : null);
    });
    return true;
  }
  const controller = new AbortController();
  const run: AIRun = { controller, jobId, started: Date.now(), sections: Object.fromEntries(sections.map((section) => [section, 'pending'])), remote: false };
  patchEntry(key, { run, lastNotice: null, undo });
  const mark = (section: DiagnoseSection, status: SectionStatus) => patchEntry(key, (entry) =>
    entry.run?.controller === controller ? { run: { ...entry.run, sections: { ...entry.run.sections, [section]: status } } } : null);

  void Promise.allSettled(sections.map(async (section) => {
    try {
      const output = await api.diagnoseDay({ job_id: jobId, workbook_id: workbookId, trading_day: day, section, ...(useSearch ? { use_external_search: true } : {}) }, controller.signal);
      addOutput(key, output);
      await landOutput(workbookId, day, output, output.run_id);
      mark(section, 'done');
    } catch (reason) {
      const wasCancelling = Boolean(entries.get(key)?.run?.cancelling);
      const is499 = reason instanceof Error && 'status' in reason && (reason as { status?: number }).status === 499;
      mark(section, isAbort(reason) || wasCancelling || is499 ? 'cancelled' : 'error');
      throw reason;
    }
  })).then(async (results) => {
    // Never clear run while a cancel HTTP request for this jobId is still in flight!
    const pendingCancel = cancelPromises.get(cancelKeyOf(key, jobId));
    const cancelConfirmed = pendingCancel ? await pendingCancel : false;
    const seconds = Math.round((Date.now() - run.started) / 1000);
    const isCancelReason = (reason: unknown) => cancelConfirmed || isAbort(reason) || (reason instanceof Error && 'status' in reason && (reason as { status?: number }).status === 499);
    const failed = results.flatMap((result, index) => {
      const section = sections[index];
      return result.status === 'rejected' && !isCancelReason(result.reason) && section ? [`${SECTION_LABEL[section]}：${describeError(result.reason, 'AI 诊断')}`] : [];
    });
    const done = results.filter((result) => result.status === 'fulfilled').length;
    const cancelled = results.some((result) => result.status === 'rejected' && isCancelReason(result.reason));
    patchEntry(key, (entry) => entry.run?.controller === controller
      ? { run: null, lastNotice: completionNotice(sections.length, done, seconds, failed, cancelled), undo: done === 0 ? null : entry.undo }
      : null);
  });
  return true;
}

/** Cancels only this day's run, awaiting server confirmation before clearing run state so a quick rerun never collides. */
export function cancelDiagnosis(workbookId: string, day: string) {
  const key = dayKey(workbookId, day);
  const run = entries.get(key)?.run;
  if (!run || run.cancelling) return;
  const cKey = cancelKeyOf(key, run.jobId);
  patchEntry(key, (entry) => entry.run === run ? { run: { ...entry.run, cancelling: true } } : null);
  const p = api.cancelDayDiagnosis({ workbook_id: workbookId, trading_day: day, ...(run.jobId ? { job_id: run.jobId } : {}) }).then(() => {
    if (run.controller) {
      run.controller.abort();
      return true;
    }
    const seconds = Math.max(0, Math.round((Date.now() - run.started) / 1000));
    const done = Object.values(run.sections).filter((s) => s === 'done').length;
    const total = Object.keys(run.sections).length || DIAGNOSE_SECTIONS.length;
    patchEntry(key, (entry) => entry.run?.started === run.started
      ? { run: null, lastNotice: completionNotice(total, done, seconds, [], true), undo: done === 0 ? null : entry.undo }
      : null);
    return true;
  }, (reason: unknown) => {
    patchEntry(key, (entry) => entry.run?.started === run.started
      ? { run: { ...entry.run, cancelling: false }, lastNotice: { tone: 'error', text: describeError(reason, '取消后台 AI 诊断') } }
      : null);
    return false;
  }).finally(() => {
    if (cancelPromises.get(cKey) === p) cancelPromises.delete(cKey);
  });
  cancelPromises.set(cKey, p);
}

/* ---------------------------------------------------------------- F5 reconnect */

const JOB_STATUS: Record<DiagnosisJobState, SectionStatus> = { PENDING: 'pending', DONE: 'done', ERROR: 'error', CANCELLED: 'cancelled' };

function sectionsOf(job: DayDiagnosisJob): AIRun['sections'] {
  return Object.fromEntries(job.sections.map((entry) => [entry.section, JOB_STATUS[entry.state] ?? 'pending']));
}

let resumeInFlight: Promise<void> | null = null;
let pollTimer: number | null = null;
let pollFailures = 0;
let pollDispatchedSeq = 0;

function adoptJobs(jobs: readonly DayDiagnosisJob[]) {
  for (const job of jobs) {
    if (!job.active) continue;
    const key = dayKey(job.workbook_id, job.trading_day);
    if (entries.get(key)?.run || finalizing.has(key)) continue;
    const started = Date.parse(job.started_at);
    patchEntry(key, { run: { controller: null, jobId: job.job_id || null, started: Number.isFinite(started) ? started : Date.now(), sections: sectionsOf(job), remote: true }, lastNotice: null, undo: null });
  }
  schedulePoll();
}

const hasRemoteRuns = () => [...entries.values()].some((entry) => entry.run?.remote && !entry.run.launching);

function schedulePoll() {
  if (pollTimer !== null || !hasRemoteRuns()) return;
  pollTimer = window.setTimeout(() => {
    pollTimer = null;
    if (!hasRemoteRuns()) return;
    const seq = ++pollDispatchedSeq;
    api.listDayDiagnosisJobs().then((jobs) => {
      pollFailures = 0;
      syncRemote(jobs, seq);
    }, (reason: unknown) => {
      pollFailures += 1;
      console.error('[journal] 轮询后台 AI 诊断作业失败', reason);
      if (pollFailures >= POLL_GIVE_UP) {
        pollFailures = 0;
        for (const entry of [...entries.values()]) {
          if (entry.run?.remote && !entry.run.launching) {
            patchEntry(entry.key, { run: null, lastNotice: { tone: 'error', text: describeError(reason, '追踪后台 AI 诊断进度') } });
          }
        }
      }
    }).finally(schedulePoll);
  }, POLL_MS);
}

function syncRemote(jobs: readonly DayDiagnosisJob[], seq: number) {
  for (const entry of [...entries.values()]) {
    const run = entry.run;
    if (!run?.remote || run.launching) continue;
    const job = jobs.find((candidate) => dayKey(candidate.workbook_id, candidate.trading_day) === entry.key && (!run.jobId || candidate.job_id === run.jobId));
    if (job?.active) {
      patchEntry(entry.key, (current) => current.run?.jobId === run.jobId && current.run?.started === run.started
        ? { run: { ...current.run, jobId: job.job_id || current.run.jobId, sections: sectionsOf(job) } }
        : null);
      continue;
    }
    // An older poll dispatched before this run's launch ACKs settled may not include the newly created server job yet.
    if (!job && run.ackPollSeq !== undefined && seq <= run.ackPollSeq) continue;
    void finalizeRemote(entry.key, run, job ?? null);
  }
  adoptJobs(jobs);
}

/** A server job finished: merge the persisted latest_ai_run into the draft, then end the run with a notice. */
async function finalizeRemote(key: string, run: AIRun, job: DayDiagnosisJob | null) {
  if (finalizing.has(key)) return;
  finalizing.add(key);
  const { workbookId, day } = splitKey(key);
  const sections = job ? sectionsOf(job) : run.sections;
  const statuses = Object.entries(sections) as [DiagnoseSection, SectionStatus][];
  const done = statuses.filter(([, status]) => status === 'done').length;
  const failed = job
    ? job.sections.filter((entry) => entry.state === 'ERROR').map((entry) => `${SECTION_LABEL[entry.section]}：${entry.error_message || entry.error_code || 'AI 诊断失败'}`)
    : [];
  const cancelled = statuses.some(([, status]) => status === 'cancelled');
  const ended = job ? Date.parse(job.updated_at) : Date.now();
  const seconds = Math.max(0, Math.round(((Number.isFinite(ended) ? ended : Date.now()) - run.started) / 1000));
  let notice = completionNotice(statuses.length, done, seconds, failed, cancelled);
  const doneRunIds = new Set((job?.sections ?? []).filter((s) => s.state === 'DONE' && s.run_id).map((s) => s.run_id as string));
  try {
    if (done > 0 && doneRunIds.size > 0) {
      const review = await api.getDailyReview(workbookId, day);
      const latest = review.latest_ai_run;
      if (latest?.output && !latest.stale && doneRunIds.has(latest.id)) {
        addOutput(key, latest.output);
        await landOutput(workbookId, day, latest.output, latest.id, review);
      }
    }
  } catch (reason) {
    notice = { tone: 'error', text: `${notice.text} ${describeError(reason, '读取后台诊断结果')}` };
  } finally {
    finalizing.delete(key);
    patchEntry(key, (entry) => entry.run?.started === run.started
      ? { run: null, lastNotice: notice, undo: done === 0 ? null : entry.undo }
      : null);
  }
}

/**
 * Re-attaches to server diagnosis jobs that are still active but have no request in this tab
 * (e.g. after F5), then polls every 1.5 s until they finish. Safe to call repeatedly.
 */
export function resumeRemoteDiagnoses(): Promise<void> {
  if (resumeInFlight) return resumeInFlight;
  resumeInFlight = api.listDayDiagnosisJobs().then(adoptJobs, (reason: unknown) => {
    console.error('[journal] 读取后台 AI 诊断作业失败，跳过刷新重连', reason);
  }).finally(() => { resumeInFlight = null; });
  return resumeInFlight;
}

/* ---------------------------------------------------------------- prior-day dependency */

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

/**
 * Earlier days of the same workbook (within 30 days) whose lessons are not in the database yet:
 * still being diagnosed, or holding unsaved edits / unconfirmed AI drafts. Newest first.
 */
export function priorDependencies(workbookId: string, day: string): PriorDependency[] {
  const found = new Map<string, PriorDependency>();
  const consider = (key: string, kind: 'running' | 'unsaved') => {
    const parts = splitKey(key);
    if (parts.workbookId !== workbookId || !(parts.day < day) || dayNumber(day) - dayNumber(parts.day) > PRIOR_WINDOW_DAYS) return;
    const current = found.get(parts.day) ?? { day: parts.day, running: false, unsaved: false };
    found.set(parts.day, kind === 'running' ? { ...current, running: true } : { ...current, unsaved: true });
  };
  for (const entry of entries.values()) if (entry.run) consider(entry.key, 'running');
  for (const draft of drafts.values()) if (draft.dirty) consider(draft.key, 'unsaved');
  for (const [key, flag] of aiPendingDays) if (flag) consider(key, 'unsaved');
  return [...found.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/* ---------------------------------------------------------------- hooks */

export function useDraft(key: string) {
  return useSyncExternalStore(subscribe, () => drafts.get(key) ?? null);
}

export function useDiagnosisEntry(key: string) {
  return useSyncExternalStore(subscribe, () => entries.get(key) ?? null);
}

export function useActiveDiagnosisCount() {
  return useSyncExternalStore(subscribe, () => {
    let count = 0;
    for (const entry of entries.values()) if (entry.run) count += 1;
    return count;
  });
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((value) => b.has(value));

/** A day set derived per store version; keeps the previous Set identity while its contents are unchanged. */
function useDaySet(workbookId: string, collect: (prefix: string, add: (day: string) => void) => void): ReadonlySet<string> {
  const cache = useRef<{ version: number; workbookId: string; value: ReadonlySet<string> } | null>(null);
  return useSyncExternalStore(subscribe, () => {
    const cached = cache.current;
    if (cached && cached.version === version && cached.workbookId === workbookId) return cached.value;
    const prefix = `${workbookId}:`;
    const next = new Set<string>();
    collect(prefix, (day) => next.add(day));
    const value = cached && cached.workbookId === workbookId && sameSet(cached.value, next) ? cached.value : next;
    cache.current = { version, workbookId, value };
    return value;
  });
}

/** Days of the workbook with a diagnosis in flight (week strip's animated dot). */
export function useDiagnosingDays(workbookId: string) {
  return useDaySet(workbookId, (prefix, add) => {
    for (const entry of entries.values()) if (entry.run && entry.key.startsWith(prefix)) add(entry.day);
  });
}

/** Days of the workbook with unconfirmed AI drafts (week strip's violet dot). */
export function useAIPendingDays(workbookId: string) {
  return useDaySet(workbookId, (prefix, add) => {
    for (const [key, flag] of aiPendingDays) if (flag && key.startsWith(prefix)) add(key.slice(prefix.length));
  });
}
