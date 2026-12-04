import { useSyncExternalStore } from 'react';
import { agentRunChatURL, agentRunStreamURL, api } from '../../contracts/api';
import type { AgentChatRequest, AgentCreateRunRequest, AgentFollowupTurn, AgentRunDetail, AgentRunState, AgentStreamEvent, AgentStreamEventKind } from '../../contracts/types';
import { errorText } from '../statistics/shared/hooks';
import { isRunning } from './agentLabels';

/*
 * Chart agent run store: a module-level singleton for the SPA lifetime. Each running run owns one SSE connection
 * (fetch + ReadableStream, Last-Event-ID resume, `seq` de-duplication) that is never tied to a mounted component,
 * so leaving #agent for #journal and coming back keeps the stream and the text intact. Structured stage results
 * are re-read from GET /agent/runs/{id} whenever a stage boundary event arrives. Components read entries through
 * useSyncExternalStore; token traffic publishes at most once per animation frame.
 */

export interface LiveText { stage1Thinking: string; stage1Content: string; stage2Thinking: string; stage2Content: string }
export interface ChatLive { question: string; reasoning: string; answer: string }
export interface AgentRunEntry {
  id: string;
  detail: AgentRunDetail | null;
  live: LiveText;
  chatLive: ChatLive | null;
  state: AgentRunState | null;
  streaming: boolean;
  error: string | null;
  /** Latest stage-boundary or system line, shown in the stream tab ("阶段一完成", "阶段二已本地短路"…). */
  events: readonly { seq: number; kind: AgentStreamEventKind; text: string }[];
  /** A follow-up is in flight for this run (survives tab switches and page changes). */
  chatSending: boolean;
}

/**
 * One SSE connection. `base` is the persisted text at open time, shown for any field the stream has not (re)sent
 * yet, e.g. stage 1 while a forced stage 2 streams. `lastSeq` advances monotonically and starts right before `stage2_start_seq` on reruns.
 */
interface Conn { controller: AbortController; lastSeq: number; live: LiveText; base: LiveText; failures: number; timer: number | null }

const EMPTY_LIVE: LiveText = { stage1Thinking: '', stage1Content: '', stage2Thinking: '', stage2Content: '' };
const entries = new Map<string, AgentRunEntry>();
const conns = new Map<string, Conn>();
const refreshSeq = new Map<string, number>();
const listeners = new Set<() => void>();
let snapshotVersion = 0;
let frame = 0;
let pageRunId: string | null = null;

function notify() {
  snapshotVersion += 1;
  for (const listener of [...listeners]) listener();
}
function notifySoon() {
  if (frame) return;
  frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => { frame = 0; notify(); }) : 0;
  if (!frame) notify();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function put(id: string, patch: Partial<AgentRunEntry>, soon = false) {
  const prev = entries.get(id) ?? { id, detail: null, live: EMPTY_LIVE, chatLive: null, state: null, streaming: false, error: null, events: [], chatSending: false };
  entries.set(id, { ...prev, ...patch });
  if (soon) notifySoon(); else notify();
}

const KINDS = new Set<AgentStreamEventKind>(['STAGE', 'THINKING', 'CONTENT', 'STAGE1_DONE', 'ROUTING_DONE', 'SHORT_CIRCUIT', 'STAGE2_DONE', 'DONE', 'ERROR']);
const BOUNDARY = new Set<AgentStreamEventKind>(['STAGE1_DONE', 'ROUTING_DONE', 'SHORT_CIRCUIT', 'STAGE2_DONE', 'DONE', 'ERROR']);
const EVENT_TEXT: Partial<Record<AgentStreamEventKind, string>> = {
  STAGE1_DONE: '阶段一诊断完成', ROUTING_DONE: '已挂载本地上下文，进入阶段二', SHORT_CIRCUIT: '阶段一判定等待：阶段二已本地短路',
  STAGE2_DONE: '阶段二决策完成', DONE: '分析完成', ERROR: '分析失败',
};

/** Validates one SSE data payload against the contract; malformed frames are dropped. */
export function parseAgentEvent(data: string): AgentStreamEvent | null {
  try {
    const raw: unknown = JSON.parse(data);
    if (typeof raw !== 'object' || raw === null) return null;
    const e = raw as Record<string, unknown>; // SAFETY: object checked; each field validated below.
    if (typeof e.seq !== 'number' || typeof e.kind !== 'string' || !KINDS.has(e.kind as AgentStreamEventKind)) return null;
    return {
      seq: e.seq, run_id: typeof e.run_id === 'string' ? e.run_id : '', stage: typeof e.stage === 'string' ? e.stage : '',
      kind: e.kind as AgentStreamEventKind, delta: typeof e.delta === 'string' ? e.delta : '',
      state: (typeof e.state === 'string' ? e.state : 'PENDING') as AgentRunState, occurred_at: typeof e.occurred_at === 'string' ? e.occurred_at : '',
    };
  } catch {
    return null;
  }
}

/** Stage 2 text when the event names stage 2 (or the run is already in stage 2); stage 1 otherwise. */
export function applyDelta(live: LiveText, event: AgentStreamEvent): LiveText {
  if (event.kind !== 'THINKING' && event.kind !== 'CONTENT') return live;
  const two = /2/.test(event.stage) || event.state === 'STAGE2_RUNNING';
  const key: keyof LiveText = `stage${two ? 2 : 1}${event.kind === 'THINKING' ? 'Thinking' : 'Content'}`;
  return { ...live, [key]: live[key] + event.delta };
}

/**
 * Reconciles GET snapshot text with event-replayed stream text without ever concatenating them:
 * - Terminal runs always use the persisted authoritative text.
 * - Active runs use the deduplicated event stream (`conn.live`) once any SSE frame has arrived, falling back to
 *   the GET snapshot only before the SSE stream delivers its first replayed frame.
 */
export const runGen = (d: Pick<AgentRunDetail, 'run_generation'> | null | undefined) => Math.max(1, d?.run_generation ?? 1);

/**
 * Monotonic snapshot guard across generations:
 * - Older generations are always rejected.
 * - Newer generations (e.g. another tab triggered ForceStage2, bumping run_generation 1 -> 2) are always accepted,
 *   cleanly transitioning a cached DONE snapshot into ROUTING/STAGE2_RUNNING.
 * - Within the same generation, a delayed running snapshot can never overwrite a terminal state.
 */
export function shouldAcceptSnapshot(
  currentState: AgentRunState | null,
  incomingState: AgentRunState,
  currentGen = 1,
  incomingGen = 1,
): boolean {
  if (incomingGen < currentGen) return false;
  if (incomingGen > currentGen) return true;
  if (currentState !== null && !isRunning(currentState) && isRunning(incomingState)) return false;
  return true;
}

export function reconcileLive(detail: AgentRunDetail, streamLive: LiveText | null, hasStreamEvents: boolean): LiveText {
  const authoritative = persistedLive(detail);
  if (!isRunning(detail.state)) return authoritative;
  if (hasStreamEvents && streamLive) return overlayLive(authoritative, streamLive);
  return authoritative;
}

export function persistedLive(detail: AgentRunDetail): LiveText {
  return { stage1Thinking: detail.stage1_thinking, stage1Content: detail.stage1_content, stage2Thinking: detail.stage2_thinking, stage2Content: detail.stage2_content };
}

/** Per field: streamed text replaces the base once it exists (never concatenated); untouched fields keep the base. */
export function overlayLive(base: LiveText, stream: LiveText): LiveText {
  return {
    stage1Thinking: stream.stage1Thinking || base.stage1Thinking, stage1Content: stream.stage1Content || base.stage1Content,
    stage2Thinking: stream.stage2Thinking || base.stage2Thinking, stage2Content: stream.stage2Content || base.stage2Content,
  };
}

async function refresh(id: string) {
  const seq = (refreshSeq.get(id) ?? 0) + 1;
  refreshSeq.set(id, seq);
  try {
    const detail = await api.getAgentRun(id);
    if ((refreshSeq.get(id) ?? 0) !== seq) return;
    const prevEntry = entries.get(id);
    const current = prevEntry?.state ?? null;
    const prevGen = runGen(prevEntry?.detail);
    const nextGen = runGen(detail);
    if (!shouldAcceptSnapshot(current, detail.state, prevGen, nextGen)) return;
    if (nextGen > prevGen && isRunning(detail.state)) {
      closeStream(id);
      const startAfter = (detail.stage2_start_seq ?? 1) - 1;
      openStream(id, { ...persistedLive(detail), stage2Thinking: '', stage2Content: '' }, Math.max(-1, startAfter));
    }
    const conn = conns.get(id);
    const live = reconcileLive(detail, conn?.live ?? null, Boolean(conn && conn.lastSeq >= 0));
    put(id, {
      detail, state: detail.state, error: detail.state === 'ERROR' ? detail.error_message || '分析失败' : null,
      live,
    });
    if (!isRunning(detail.state)) closeStream(id);
  } catch (error) {
    if ((refreshSeq.get(id) ?? 0) !== seq) return;
    put(id, { error: `读取运行记录失败：${errorText(error)}` });
  }
}

const RETRY_BASE_MS = 600, RETRY_MAX_MS = 8000, GIVE_UP = 8;

function sameOriginStreamURL(id: string): string {
  const url = new URL(agentRunStreamURL(id), window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.endsWith(`/agent/runs/${encodeURIComponent(id)}/stream`)) {
    throw new Error(`拒绝非同源的盘面 Agent 实时流地址：${url.origin}${url.pathname}`);
  }
  return url.href;
}

function sameOriginChatURL(id: string): string {
  const url = new URL(agentRunChatURL(id), window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.endsWith(`/agent/runs/${encodeURIComponent(id)}/chat`)) {
    throw new Error(`拒绝非同源的盘面 Agent 追问地址：${url.origin}${url.pathname}`);
  }
  return url.href;
}

/** Handles one SSE message; returns false once the stream is finished. */
function dispatch(id: string, conn: Conn, name: string, data: string): boolean {
  if (name === 'done') { void refresh(id); return false; }
  if (name !== 'message' || !data) return true;
  const event = parseAgentEvent(data);
  if (!event || event.seq <= conn.lastSeq) return true;
  conn.lastSeq = event.seq;
  conn.failures = 0;
  conn.live = applyDelta(conn.live, event);
  const entry = entries.get(id);
  const line = EVENT_TEXT[event.kind] ?? (event.kind === 'STAGE' && event.delta ? event.delta : null);
  const events = line ? [...(entry?.events ?? []), { seq: event.seq, kind: event.kind, text: event.kind === 'ERROR' && event.delta ? `${line}：${event.delta}` : line }].slice(-30) : entry?.events ?? [];
  put(id, { live: overlayLive(conn.base, conn.live), state: event.state, events, streaming: true, ...(event.kind === 'ERROR' ? { error: event.delta || '分析失败' } : {}) }, !line);
  // Terminal by kind or by state (DONE / ERROR / CANCELLED): stop reading and pull the persisted detail once.
  const terminal = event.kind === 'DONE' || event.kind === 'ERROR' || !isRunning(event.state);
  if (terminal || BOUNDARY.has(event.kind)) void refresh(id);
  return !terminal;
}

/** Starting cursor right before a forced stage-2 rerun's first event, independent of client/server wall clocks. */
export function forceStartCursor(detail: Pick<AgentRunDetail, 'stage2_start_seq'>): number {
  const start = detail.stage2_start_seq ?? 0;
  return start > 0 ? start - 1 : -1;
}

async function connect(id: string, conn: Conn) {
  const headers: Record<string, string> = { Accept: 'text/event-stream' };
  if (conn.lastSeq >= 0) headers['Last-Event-ID'] = String(conn.lastSeq);
  const response = await fetch(sameOriginStreamURL(id), { headers, cache: 'no-store', signal: conn.controller.signal });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '', name = 'message', data: string[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return true;
    buffer += value;
    const rows = buffer.split(/\r\n|\r|\n/);
    buffer = rows.pop() ?? '';
    for (const row of rows) {
      if (row === '') {
        const more = dispatch(id, conn, name, data.join('\n'));
        name = 'message'; data = [];
        if (!more) { await reader.cancel().catch(() => {}); return false; }
        continue;
      }
      if (row.startsWith(':')) continue;
      const colon = row.indexOf(':');
      const field = colon < 0 ? row : row.slice(0, colon);
      const content = colon < 0 ? '' : row.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') name = content || 'message'; else if (field === 'data') data.push(content);
    }
  }
}

function run(id: string, conn: Conn) {
  conn.timer = null;
  if (conn.controller.signal.aborted) return;
  connect(id, conn).then((ended) => {
    if (conns.get(id) !== conn || conn.controller.signal.aborted) return;
    // A clean end without `done` means the server closed early; re-read and reconnect while still running.
    if (ended) { void refresh(id); retry(id, conn, '实时流已断开'); } else closeStream(id);
  }, (reason: unknown) => {
    if (conns.get(id) !== conn || conn.controller.signal.aborted) return;
    retry(id, conn, `实时流暂不可用（${reason instanceof Error ? reason.message : String(reason)}）`);
  });
}

function retry(id: string, conn: Conn, why: string) {
  conn.failures += 1;
  if (conn.failures > GIVE_UP) {
    closeStream(id);
    put(id, { error: `${why}，已停止重连；可在「历史回放」重新载入该记录。` });
    return;
  }
  if (!isRunning(entries.get(id)?.state)) { closeStream(id); return; }
  const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(conn.failures - 1, 6));
  conn.timer = window.setTimeout(() => { if (conns.get(id) === conn) run(id, conn); }, delay);
}

function openStream(id: string, base: LiveText = EMPTY_LIVE, startAfterSeq = -1) {
  if (conns.has(id)) return;
  const conn: Conn = { controller: new AbortController(), lastSeq: startAfterSeq, live: EMPTY_LIVE, base, failures: 0, timer: null };
  conns.set(id, conn);
  put(id, { streaming: true });
  run(id, conn);
}

export function closeStream(id: string) {
  const conn = conns.get(id);
  if (!conn) return;
  conns.delete(id);
  if (conn.timer !== null) window.clearTimeout(conn.timer);
  conn.controller.abort();
  if (entries.has(id)) put(id, { streaming: false });
}

/* ---------------------------------------------------------------- public API */

/** Loads a run and attaches its stream while it is still running. */
export async function watchRun(id: string): Promise<void> {
  await refresh(id);
  if (isRunning(entries.get(id)?.state)) openStream(id);
}

export async function startRun(input: AgentCreateRunRequest): Promise<string> {
  const detail = await api.createAgentRun(input);
  put(detail.id, { detail, state: detail.state, live: EMPTY_LIVE, events: [], error: null });
  setPageRun(detail.id);
  if (isRunning(detail.state)) openStream(detail.id);
  return detail.id;
}

export async function cancelRun(id: string): Promise<void> {
  await api.cancelAgentRun(id);
  await refresh(id);
  closeStream(id);
}

/**
 * 「强制深入阶段二」: POST /agent/runs/{id}/stage2 re-runs stage 2 on the run's own stage-1 snapshot. The entry is moved
 * to ROUTING explicitly (an operator action, not a delayed GET, so the terminal→running guard of shouldAcceptSnapshot
 * does not apply here) and refreshSeq is bumped so an older in-flight GET carrying DONE cannot land afterwards.
 */
export async function forceStage2(id: string): Promise<void> {
  const entry = entries.get(id);
  if (!entry?.detail || isRunning(entry.state)) return;
  const detail = await api.forceAgentStage2(id);
  closeStream(id);
  const state: AgentRunState = isRunning(detail.state) ? detail.state : 'ROUTING';
  const next = forcedEntry(entries.get(id) ?? entry, detail, state);
  refreshSeq.set(id, (refreshSeq.get(id) ?? 0) + 1);
  put(id, next);
  openStream(id, next.live, forceStartCursor(detail));
}

/** Entry patch right after a forced stage 2 was accepted: running state, stage-2 text cleared, stage 1 kept. */
export function forcedEntry(prev: AgentRunEntry, detail: AgentRunDetail, state: AgentRunState): Partial<AgentRunEntry> & { live: LiveText } {
  const live: LiveText = { ...persistedLive(detail), stage2Thinking: '', stage2Content: '' };
  return {
    detail: { ...detail, state, gate_short_circuited: false }, state, live, error: null,
    events: [...prev.events, { seq: (prev.events.at(-1)?.seq ?? 0) + 0.5, kind: 'STAGE' as const, text: '已请求强制深入阶段二推演' }].slice(-30),
  };
}

/**
 * Follow-up question; streams THINKING/CONTENT chunks in real time and appends the persisted turn on completion.
 * `refreshSnapshot` asks the backend to fold the bars closed since the run into the answer (refresh_snapshot).
 */
export async function sendFollowup(id: string, message: string, refreshSnapshot = true): Promise<AgentFollowupTurn> {
  if (entries.get(id)?.chatSending) throw new Error('上一条追问仍在生成，请稍候');
  let reasoning = '', answer = '';
  put(id, { chatLive: { question: message, reasoning: '', answer: '' }, chatSending: true });
  try {
    const response = await fetch(sameOriginChatURL(id), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
      body: JSON.stringify({ message, refresh_snapshot: refreshSnapshot } satisfies AgentChatRequest),
    });
    const ct = response.headers.get('Content-Type') ?? '';
    if (!response.ok) {
      const payload = ct.includes('application/json') ? await response.json().catch(() => null) as { error?: { message?: string } } | null : null;
      throw new Error(payload?.error?.message || `HTTP ${response.status}`);
    }
    if (!ct.includes('text/event-stream') || !response.body) {
      const turn = await response.json() as AgentFollowupTurn;
      const entry = entries.get(id);
      if (entry?.detail) put(id, { chatLive: null, chatSending: false, detail: { ...entry.detail, followups: [...entry.detail.followups.filter((t) => t.id !== turn.id), turn] } });
      else put(id, { chatLive: null, chatSending: false });
      return turn;
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    let finalTurn: AgentFollowupTurn | null = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split(/\r\n|\r|\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trimStart();
        if (!raw || raw === '[DONE]') continue;
        const frame = JSON.parse(raw) as { kind?: string; delta?: string; turn?: AgentFollowupTurn; error?: string };
        if (frame.kind === 'THINKING' && frame.delta) {
          reasoning += frame.delta;
          put(id, { chatLive: { question: message, reasoning, answer } }, true);
        } else if (frame.kind === 'CONTENT' && frame.delta) {
          answer += frame.delta;
          put(id, { chatLive: { question: message, reasoning, answer } }, true);
        } else if (frame.kind === 'TURN' && frame.turn) {
          finalTurn = frame.turn;
        } else if (frame.kind === 'ERROR') {
          throw new Error(frame.error || '追问失败');
        }
      }
    }
    if (!finalTurn) {
      throw new Error('追问连接中断，未收到持久化回答，请重试');
    }
    const entry = entries.get(id);
    if (entry?.detail) put(id, { chatLive: null, chatSending: false, detail: { ...entry.detail, followups: [...entry.detail.followups.filter((t) => t.id !== finalTurn.id), finalTurn] } });
    else put(id, { chatLive: null, chatSending: false });
    return finalTurn;
  } catch (error) {
    put(id, { chatLive: null, chatSending: false });
    throw error;
  }
}

export function forgetRun(id: string) {
  closeStream(id);
  refreshSeq.delete(id);
  entries.delete(id);
  if (pageRunId === id) pageRunId = null;
  notify();
}

/** The run shown on #agent survives page switches (module state, not component state). */
export function setPageRun(id: string | null) { pageRunId = id; notify(); }

/** After a reload, re-attach to runs the server still reports as running. */
let resumed = false;
export async function resumeAgentRuns(): Promise<void> {
  if (resumed) return;
  resumed = true;
  try {
    const runs = await api.listAgentRuns({ limit: 20 });
    for (const summary of runs) if (isRunning(summary.state)) void watchRun(summary.id);
  } catch {
    resumed = false; // The agent backend may be unavailable; the next page visit retries.
  }
}

/** Current page run id outside React (async continuations that must not act on a stale closure). */
export const getPageRun = () => pageRunId;
export const getAgentEntry = (id: string | null) => (id ? entries.get(id) ?? null : null);
const activeCount = () => [...entries.values()].filter((e) => isRunning(e.state)).length;

export function useAgentEntry(id: string | null): AgentRunEntry | null {
  return useSyncExternalStore(subscribe, () => getAgentEntry(id), () => null);
}
export function usePageRunId(): string | null {
  return useSyncExternalStore(subscribe, () => pageRunId, () => null);
}
export function useActiveAgentRunCount(): number {
  return useSyncExternalStore(subscribe, activeCount, () => 0);
}
/** Test hook: the snapshot version moves on every publish. */
export const storeVersion = () => snapshotVersion;
