import { useCallback, useSyncExternalStore } from 'react';
import { dayDiagnosisStreamURL } from '../../contracts/api';
import { plainNumberText } from '../../components/trade/aiNumbers';
import type { AIStreamEvent, AIStreamKind, DiagnoseSection } from '../../contracts/types';

/*
 * Live diagnosis ticker: one SSE connection per running day, owned by diagnosisStore's run lifecycle
 * (opened when a day's run starts or is adopted after F5, closed the moment the run ends). It lives at
 * module level, so leaving the journal keeps the connection; the server ring buffer replays on reconnect
 * and `seq` de-duplicates. Token traffic never touches the store's global `emit()`: each day has its own
 * listener set and publishes at most once per animation frame.
 */

export type LiveKind = AIStreamKind | 'SYSTEM';

export interface LiveLine {
  id: number;
  section: DiagnoseSection | null;
  kind: LiveKind;
  text: string;
  /** Still receiving tokens of its (section, kind) channel. */
  open: boolean;
  /** Created by a length split of a longer logical line. */
  continued: boolean;
}

export interface LiveSnapshot {
  lines: readonly LiveLine[];
  /** The line that received the latest token (carries the cursor). */
  hotId: number;
}

interface LiveStream {
  key: string;
  url: string;
  controller: AbortController;
  connGen: number;
  openedAt: number;
  lines: LiveLine[];
  nextId: number;
  hotId: number;
  lastSeq: number;
  finished: boolean;
  failures: number;
  /** System notice of the current connection problem, so retries do not repeat it. */
  troubled: boolean;
  retryTimer: number | null;
  snapshot: LiveSnapshot | null;
  dirty: boolean;
  unpurgedForZen: boolean;
}

const MAX_LINES = 40;
const MAX_CHARS = 4000;
/** A logical line closes at the first break after SOFT monospace columns (CJK counts 2), or hard at HARD. */
const SOFT = 110;
const HARD = 160;
/** An open channel line keeps growing in place while it is among the last few lines (parallel chapters). */
const OPEN_WINDOW = 4;
const RETRY_BASE_MS = 600;
const RETRY_MAX_MS = 8000;
const BREAK = /[\s，。；！？、]|[,;](?!\d)/gu;

const SECTIONS = new Set<DiagnoseSection>(['ALL', 'OVERVIEW_CONCLUSION', 'EXECUTION_DISCIPLINE', 'KEY_TRADES']);
const KINDS = new Set<AIStreamKind>(['TOOL', 'THINKING', 'CONTENT']);

const streams = new Map<string, LiveStream>();
const listeners = new Map<string, Set<() => void>>();
let frame = 0;

/* ---------------------------------------------------------------- publish */

function schedule(stream: LiveStream) {
  stream.dirty = true;
  if (frame || !listeners.get(stream.key)?.size) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    for (const [key, set] of listeners) {
      if (!streams.get(key)?.dirty) continue;
      for (const listener of [...set]) listener();
    }
  });
}

function notifyNow(key: string) {
  for (const listener of [...(listeners.get(key) ?? [])]) listener();
}

function snapshotOf(key: string): LiveSnapshot | null {
  const stream = streams.get(key);
  if (!stream) return null;
  if (stream.dirty || !stream.snapshot) {
    stream.snapshot = { lines: stream.lines.map((line) => ({ ...line })), hotId: stream.hotId };
    stream.dirty = false;
  }
  return stream.snapshot;
}

/* ---------------------------------------------------------------- lines */

function trim(stream: LiveStream) {
  let chars = stream.lines.reduce((sum, line) => sum + line.text.length, 0);
  while (stream.lines.length > 1 && (stream.lines.length > MAX_LINES || chars > MAX_CHARS)) {
    chars -= stream.lines.shift()?.text.length ?? 0;
  }
}

function pushLine(stream: LiveStream, section: DiagnoseSection | null, kind: LiveKind, text: string, continued = false): LiveLine {
  const line: LiveLine = { id: ++stream.nextId, section, kind, text, open: kind !== 'SYSTEM', continued };
  stream.lines.push(line);
  stream.hotId = line.id;
  trim(stream);
  return line;
}

function systemLine(stream: LiveStream, text: string) {
  pushLine(stream, null, 'SYSTEM', text);
  schedule(stream);
}

/** The open line of a (section, kind) channel near the bottom, or a fresh one. A section streams one kind at a time. */
function channelLine(stream: LiveStream, section: DiagnoseSection, kind: AIStreamKind, continued: boolean): LiveLine {
  let found: LiveLine | null = null;
  stream.lines.forEach((line, index) => {
    if (!line.open || line.section !== section) return;
    if (line.kind === kind && index >= stream.lines.length - OPEN_WINDOW) found = line;
    else line.open = false;
  });
  return found ?? pushLine(stream, section, kind, '', continued);
}

/** First break at or after `from` (relative to the incoming text) that does not split a ⟦…⟧ number marker. */
function breakAt(current: string, text: string, from: number, until: number): number {
  BREAK.lastIndex = from;
  for (let match = BREAK.exec(text); match && match.index < until; match = BREAK.exec(text)) {
    const head = current + text.slice(0, match.index + 1);
    if (head.lastIndexOf('⟦') <= head.lastIndexOf('⟧')) return match.index + 1;
  }
  return -1;
}

const wide = (code: number) => code >= 0x2e80;
const columns = (text: string) => { let n = 0; for (let i = 0; i < text.length; i += 1) n += wide(text.charCodeAt(i)) ? 2 : 1; return n; };
/** Index at which `text` has used `cols` monospace columns; text.length when it never does. */
function indexAtColumns(text: string, cols: number) {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (n >= cols) return i;
    n += wide(text.charCodeAt(i)) ? 2 : 1;
  }
  return text.length;
}

function write(stream: LiveStream, section: DiagnoseSection, kind: AIStreamKind, input: string) {
  let text = input;
  let continued = false;
  while (text) {
    const line = channelLine(stream, section, kind, continued);
    const used = columns(line.text);
    const softFrom = indexAtColumns(text, SOFT - used);
    const room = Math.max(1, indexAtColumns(text, HARD - used));
    let cut = softFrom < text.length ? breakAt(line.text, text, softFrom, Math.min(text.length, room)) : -1;
    if (cut < 0 && text.length > room) cut = room;
    stream.hotId = line.id;
    if (cut < 0) {
      line.text += text;
      return;
    }
    line.text += text.slice(0, cut);
    line.open = false;
    text = text.slice(cut).replace(/^\s+/u, '');
    continued = true;
  }
}

function feed(stream: LiveStream, event: AIStreamEvent) {
  event.delta.split('\n').forEach((part, index) => {
    if (index > 0) {
      for (const line of stream.lines) if (line.open && line.section === event.section && line.kind === event.kind) line.open = false;
    }
    if (part) write(stream, event.section, event.kind, part);
  });
  trim(stream);
  schedule(stream);
}

/* ---------------------------------------------------------------- SSE */

function parseEvent(data: string): AIStreamEvent | null {
  let value: unknown;
  try { value = JSON.parse(data); } catch { value = null; }
  const event = value as Partial<AIStreamEvent> | null;
  if (!event || typeof event !== 'object' || typeof event.delta !== 'string' || typeof event.seq !== 'number'
    || !SECTIONS.has(event.section as DiagnoseSection) || !KINDS.has(event.kind as AIStreamKind)) {
    console.error('[journal] 丢弃无法识别的 AI 实时流分片', data.slice(0, 200));
    return null;
  }
  return event as AIStreamEvent;
}

function finish(stream: LiveStream) {
  stream.finished = true;
  stream.controller.abort();
  for (const line of stream.lines) line.open = false;
  systemLine(stream, '模型输出完毕，正在合并章节草稿…');
}

/** Dispatches one complete SSE message; returns false once the stream is done. */
function dispatch(stream: LiveStream, gen: number, signal: AbortSignal, name: string, data: string): boolean {
  if (streams.get(stream.key) !== stream || stream.connGen !== gen || signal.aborted) return false;
  if (name === 'done') {
    // GET /stream is opened in the same tick as POST /diagnose-day and may arrive 1ms before the job registers.
    if (stream.lastSeq < 0 && Date.now() - stream.openedAt < 2500) {
      stream.retryTimer = window.setTimeout(() => {
        if (streams.get(stream.key) === stream && stream.connGen === gen && !signal.aborted) run(stream);
      }, 60);
      return false;
    }
    finish(stream);
    return false;
  }
  if (name !== 'message' || !data) return true;
  const event = parseEvent(data);
  if (!event || event.seq <= stream.lastSeq) return true;
  stream.lastSeq = event.seq;
  stream.unpurgedForZen = true;
  if (stream.troubled) { stream.troubled = false; systemLine(stream, '流式通道已恢复，继续接收…'); }
  stream.failures = 0;
  feed(stream, event);
  return true;
}

/** The stream endpoint must stay on this origin under the API prefix; anything else is a contract bug. */
function sameOriginStreamURL(raw: string): string {
  const url = new URL(raw, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.endsWith('/ai/diagnose-day/stream')) {
    throw new Error(`拒绝非同源的 AI 实时流地址：${url.origin}${url.pathname}`);
  }
  return url.href;
}

async function connect(stream: LiveStream, signal: AbortSignal, gen: number) {
  const headers: Record<string, string> = { Accept: 'text/event-stream' };
  if (stream.lastSeq >= 0) headers['Last-Event-ID'] = String(stream.lastSeq);
  const endpoint = sameOriginStreamURL(stream.url);
  const response = await fetch(endpoint, { headers, cache: 'no-store', signal });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let name = 'message';
  let data: string[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const rows = buffer.split(/\r\n|\r|\n/);
    buffer = rows.pop() ?? '';
    for (const row of rows) {
      if (row === '') {
        const more = dispatch(stream, gen, signal, name, data.join('\n'));
        name = 'message';
        data = [];
        if (!more) { await reader.cancel().catch(() => {}); return; }
        continue;
      }
      if (row.startsWith(':')) continue;
      const colon = row.indexOf(':');
      const field = colon < 0 ? row : row.slice(0, colon);
      const content = colon < 0 ? '' : row.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') name = content || 'message';
      else if (field === 'data') data.push(content);
    }
  }
}

function run(stream: LiveStream) {
  stream.retryTimer = null;
  const controller = stream.controller;
  const { signal } = controller;
  if (signal.aborted) return;
  const gen = ++stream.connGen;
  connect(stream, signal, gen).then(() => {
    if (streams.get(stream.key) !== stream || stream.connGen !== gen || stream.finished || stream.retryTimer !== null || signal.aborted) return;
    retry(stream, gen, signal, '流式通道已断开');
  }, (reason: unknown) => {
    if (streams.get(stream.key) !== stream || stream.connGen !== gen || signal.aborted) return;
    retry(stream, gen, signal, `实时流暂不可用（${reason instanceof Error ? reason.message : String(reason)}）`);
  });
}

/** Reconnects with backoff while the run is alive; the ring buffer replays, `seq` drops duplicates. */
function retry(stream: LiveStream, gen: number, signal: AbortSignal, why: string) {
  if (streams.get(stream.key) !== stream || stream.connGen !== gen || signal.aborted) return;
  stream.failures += 1;
  if (!stream.troubled) {
    stream.troubled = true;
    console.error(`[journal] AI 实时流 ${stream.key}：${why}，将自动重连`);
    systemLine(stream, `${why}，诊断仍在后台进行，正在重连…`);
  }
  const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(stream.failures - 1, 6));
  stream.retryTimer = window.setTimeout(() => {
    if (streams.get(stream.key) === stream && stream.connGen === gen && !signal.aborted) run(stream);
  }, delay);
}

/* ---------------------------------------------------------------- display */

/** A number marker still being streamed ("⟦$:+90"); its value must not leak before the closing ⟧. */
const OPEN_MARKER = /⟦[^⟧]*$/u;
/** Digits a still-growing line ends with may become an amount once "USD" / "美元" arrives. */
const TRAILING_NUMBER = /[+\-−]?\d[\d,]*(?:\.\d*)?\s?[kKmMbB万亿]?\s?(?:[Uu](?:[Ss][Dd]?)?|美)?$/u;
/** Digits a length-split or newline-split line starts with (including leading spaces) may be the tail of an amount on the previous line. */
const LEADING_NUMBER = /^\s*[+\-−]?[\d,.]+/u;
/** Any dollar sign not already part of a masked amount ("$" streamed ahead of its digits). */
const BARE_DOLLAR = /\$(?!••••)/gu;

const CURRENCY_PREFIX_TAIL = /(?:⟦(?:\$:?)?|(?:US\$|USD|\$))\s*$/iu;
const CURRENCY_SUFFIX_HEAD = /^\s*(?:USD\b|美元|美金)/iu;

/** Display text of one line: markers resolved; in Zen mode every amount, partial or cross-line, is masked. */
export function liveLineText(line: LiveLine, zen: boolean, prevRaw = '', nextRaw = '') {
  let text = line.open ? line.text.replace(OPEN_MARKER, zen ? '••••' : '…') : line.text;
  text = plainNumberText(text, zen);
  if (!zen) return text;
  if (line.continued || CURRENCY_PREFIX_TAIL.test(prevRaw)) {
    text = text.replace(LEADING_NUMBER, (m) => (m.match(/^\s*/u)?.[0] ?? '') + '••••');
  }
  if (CURRENCY_SUFFIX_HEAD.test(line.text) && TRAILING_NUMBER.test(prevRaw)) text = text.replace(CURRENCY_SUFFIX_HEAD, '$••••');
  if (line.open || CURRENCY_SUFFIX_HEAD.test(nextRaw)) text = text.replace(TRAILING_NUMBER, '••••');
  return text.replace(BARE_DOLLAR, '$••••');
}

/** Ensures a stream holds no pre-Zen plaintext lines, whether Zen was toggled on-page or before remounting. */
export function ensureZenStreamClean(key: string, zen: boolean, wasZen: boolean) {
  const stream = streams.get(key);
  if (!stream || stream.finished || !zen) return;
  if (!wasZen || stream.unpurgedForZen) {
    pauseSocket(stream);
    stream.lines = [];
    stream.lastSeq = -1;
    stream.snapshot = null;
    stream.unpurgedForZen = false;
    pushLine(stream, null, 'SYSTEM', '已切换隐私模式，正在同步脱敏流…');
    notifyNow(key);
    if ((listeners.get(key)?.size ?? 0) > 0) resumeSocket(stream);
  }
}

/* ---------------------------------------------------------------- lifecycle (driven by diagnosisStore) */

export function openLiveStream(key: string, workbookId: string, day: string) {
  if (streams.has(key)) return;
  const stream: LiveStream = {
    key, url: dayDiagnosisStreamURL(workbookId, day), controller: new AbortController(), connGen: 0, openedAt: Date.now(), lines: [], nextId: 0, hotId: 0,
    lastSeq: -1, finished: false, failures: 0, troubled: false, retryTimer: null, snapshot: null, dirty: true, unpurgedForZen: false,
  };
  streams.set(key, stream);
  pushLine(stream, null, 'SYSTEM', '正在建立流式通道并汇总当日账本证据…');
  notifyNow(key);
  if ((listeners.get(key)?.size ?? 0) > 0) run(stream);
}

function pauseSocket(stream: LiveStream) {
  stream.connGen += 1;
  stream.controller.abort();
  if (stream.retryTimer !== null) { window.clearTimeout(stream.retryTimer); stream.retryTimer = null; }
}

function resumeSocket(stream: LiveStream) {
  if (stream.finished || !stream.controller.signal.aborted) return;
  stream.controller = new AbortController();
  stream.failures = 0;
  stream.troubled = false;
  run(stream);
}

/** Ends the connection and drops every buffered line; nothing of the run's text survives. */
export function closeLiveStream(key: string) {
  const stream = streams.get(key);
  if (!stream) return;
  streams.delete(key);
  pauseSocket(stream);
  stream.lines = [];
  notifyNow(key);
}

export function useLiveStream(key: string): LiveSnapshot | null {
  const subscribe = useCallback((listener: () => void) => {
    let set = listeners.get(key);
    if (!set) { set = new Set(); listeners.set(key, set); }
    const wasEmpty = set.size === 0;
    set.add(listener);
    const stream = streams.get(key);
    if (stream) {
      if (wasEmpty) {
        if (stream.controller.signal.aborted) resumeSocket(stream);
        else if (stream.retryTimer === null && stream.lastSeq < 0) run(stream);
      }
      if (stream.dirty) schedule(stream);
    }
    return () => {
      set.delete(listener);
      if (set.size === 0) {
        listeners.delete(key);
        const current = streams.get(key);
        if (current) pauseSocket(current);
      }
    };
  }, [key]);
  const read = () => snapshotOf(key);
  return useSyncExternalStore(subscribe, read, read);
}
