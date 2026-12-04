import { useSyncExternalStore } from 'react';
import { agentRunStreamURL, api } from '../../contracts/api';
import type { AgentCreateRunRequest, AgentFollowupTurn, AgentRunDetail, AgentRunState, AgentStreamEvent, AgentStreamEventKind } from '../../contracts/types';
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
export interface AgentRunEntry {
  id: string;
  detail: AgentRunDetail | null;
  live: LiveText;
  state: AgentRunState | null;
  streaming: boolean;
  error: string | null;
  /** Latest stage-boundary or system line, shown in the stream tab ("阶段一完成", "阶段二已本地短路"…). */
  events: readonly { seq: number; kind: AgentStreamEventKind; text: string }[];
}

interface Conn { controller: AbortController; lastSeq: number; failures: number; timer: number | null }

const EMPTY_LIVE: LiveText = { stage1Thinking: '', stage1Content: '', stage2Thinking: '', stage2Content: '' };
const entries = new Map<string, AgentRunEntry>();
const conns = new Map<string, Conn>();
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
  const prev = entries.get(id) ?? { id, detail: null, live: EMPTY_LIVE, state: null, streaming: false, error: null, events: [] };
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

async function refresh(id: string) {
  try {
    const detail = await api.getAgentRun(id);
    const entry = entries.get(id);
    // Server text is authoritative once a stage lands; keep the live buffer only while it is longer (still streaming).
    const live = entry?.live ?? EMPTY_LIVE;
    put(id, {
      detail, state: detail.state, error: detail.state === 'ERROR' ? detail.error_message || '分析失败' : null,
      live: {
        stage1Thinking: longer(detail.stage1_thinking, live.stage1Thinking), stage1Content: longer(detail.stage1_content, live.stage1Content),
        stage2Thinking: longer(detail.stage2_thinking, live.stage2Thinking), stage2Content: longer(detail.stage2_content, live.stage2Content),
      },
    });
    if (!isRunning(detail.state)) closeStream(id);
  } catch (error) {
    put(id, { error: `读取运行记录失败：${errorText(error)}` });
  }
}
const longer = (a: string, b: string) => (b.length > a.length ? b : a);

const RETRY_BASE_MS = 600, RETRY_MAX_MS = 8000, GIVE_UP = 8;

function sameOriginStreamURL(id: string): string {
  const url = new URL(agentRunStreamURL(id), window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.endsWith(`/agent/runs/${encodeURIComponent(id)}/stream`)) {
    throw new Error(`拒绝非同源的盘面 Agent 实时流地址：${url.origin}${url.pathname}`);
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
  const entry = entries.get(id);
  const live = applyDelta(entry?.live ?? EMPTY_LIVE, event);
  const line = EVENT_TEXT[event.kind] ?? (event.kind === 'STAGE' && event.delta ? event.delta : null);
  const events = line ? [...(entry?.events ?? []), { seq: event.seq, kind: event.kind, text: event.kind === 'ERROR' && event.delta ? `${line}：${event.delta}` : line }].slice(-30) : entry?.events ?? [];
  put(id, { live, state: event.state, events, streaming: true, ...(event.kind === 'ERROR' ? { error: event.delta || '分析失败' } : {}) }, !line);
  // Terminal by kind or by state (DONE / ERROR / CANCELLED): stop reading and pull the persisted detail once.
  const terminal = event.kind === 'DONE' || event.kind === 'ERROR' || !isRunning(event.state);
  if (terminal || BOUNDARY.has(event.kind)) void refresh(id);
  return !terminal;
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

function openStream(id: string) {
  if (conns.has(id)) return;
  const conn: Conn = { controller: new AbortController(), lastSeq: -1, failures: 0, timer: null };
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
  closeStream(id);
  await refresh(id);
}

/** Follow-up question; the answer is appended to the run's followups. */
export async function sendFollowup(id: string, message: string): Promise<AgentFollowupTurn> {
  const turn = await api.sendAgentChat(id, { message });
  const entry = entries.get(id);
  if (entry?.detail) put(id, { detail: { ...entry.detail, followups: [...entry.detail.followups.filter((t) => t.id !== turn.id), turn] } });
  return turn;
}

export function forgetRun(id: string) {
  closeStream(id);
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
