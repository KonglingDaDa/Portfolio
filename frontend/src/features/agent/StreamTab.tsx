import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Loader2, Lock, Send } from 'lucide-react';
import type { AgentRunDetail } from '../../contracts/types';
import { RUN_STATE_LABEL, isRunning } from './agentLabels';
import type { AgentRunEntry, ChatLive, LiveText } from './agentStore';
import { ExecutiveCard } from './ExecutiveCard';
import { KRefText } from './KRefText';
import type { FocusBars } from './KRefText';
import { maskPrices } from './privacy';

export const QUICK_QUESTIONS = ['最新 K 线走完后原计划还有效吗？', '哪根 K 线收盘算结构失效？', '当前多空双边的关键触发位在哪？'] as const;

interface Props {
  detail: AgentRunDetail | null;
  /** Detail for the executive card (null while a demo replay has not reached the plan yet). */
  card: AgentRunDetail | null;
  live: LiveText; chatLive: ChatLive | null; events: AgentRunEntry['events']; zen: boolean;
  demo: boolean; canChat: boolean; chatSending: boolean;
  onSend: (message: string, refreshSnapshot: boolean) => Promise<void>;
  onFocus: FocusBars | null; onPrefill: (() => void) | null; onForce: (() => void) | null; forcing: boolean;
}

/** Reasoning of one stage: open and scrolling while it streams, folded (height-capped) once the stage is done. */
function Thinking({ title, text, zen, streaming }: { title: string; text: string; zen: boolean; streaming: boolean }) {
  if (!text) return null;
  return (
    <details className="ag-stream-block is-think" open={streaming || undefined}>
      <summary><b className="ag-think-title">{title}</b><span className="ag-quiet">{streaming ? '生成中…' : `${text.length} 字 · 展开`}</span></summary>
      <pre>{maskPrices(text, zen)}</pre>
    </details>
  );
}

/** Elapsed seconds of a running run, ticking at 10 fps; null once it stops. */
function useElapsed(detail: AgentRunDetail | null): number | null {
  const running = isRunning(detail?.state);
  const since = useRef<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  if (!running) since.current = null;
  else if (since.current === null) {
    const created = Date.parse(detail?.created_at ?? '');
    const early = detail?.state === 'PENDING' || detail?.state === 'STAGE1_RUNNING';
    since.current = early && Number.isFinite(created) ? Math.min(created, Date.now()) : Date.now();
  }
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(id);
  }, [running]);
  return running && since.current !== null ? Math.max(0, (now - since.current) / 1000) : null;
}

/** 推演与对话: one quiet state line, the conclusion first once it exists, folded reasoning beneath, then follow-ups. */
export function StreamTab({ detail, card, live, chatLive, events, zen, demo, canChat, chatSending, onSend, onFocus, onPrefill, onForce, forcing }: Props) {
  const [message, setMessage] = useState('');
  const [refresh, setRefresh] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const elapsed = useElapsed(demo ? null : detail);
  const chatLen = (chatLive?.reasoning.length ?? 0) + (chatLive?.answer.length ?? 0);
  const textLength = live.stage1Thinking.length + live.stage2Thinking.length + chatLen;
  const turns = detail?.followups.length ?? 0;
  const state = detail?.state;
  const s1Streaming = state === 'PENDING' || state === 'STAGE1_RUNNING';
  const s2Streaming = state === 'ROUTING' || state === 'STAGE2_RUNNING';

  // Never keep plaintext draft text in React state or DOM once privacy mode turns on.
  useEffect(() => { if (zen) { setMessage(''); setError(null); } }, [zen]);

  // Follow the newest text while the reader is near the bottom.
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }, [textLength, turns, events.length]);

  async function send(text: string) {
    const value = text.trim();
    if (!value || zen || chatSending || demo || !canChat) return;
    setError(null);
    try { await onSend(value, refresh); setMessage(''); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  function submit(event: FormEvent) { event.preventDefault(); void send(message); }

  // Once the plan exists and nothing streams, the decision leads; while a stage streams its reasoning stays on top.
  const streaming = (s1Streaming || s2Streaming) && !demo;
  const conclusionFirst = !streaming;
  const execCard = card ? <ExecutiveCard detail={card} zen={zen} demo={demo} onFocus={onFocus} onPrefill={onPrefill} forcing={forcing} {...(onForce ? { onForce } : {})} /> : null;
  // The stage log is progress noise: shown while the run moves or after it failed, never on a finished desk.
  const showEvents = events.length > 0 && (isRunning(state) || state === 'ERROR' || state === 'CANCELLED');
  return (
    <div className="ag-stream">
      <div className="ag-stream-scroll" ref={scroller} aria-live="polite" aria-busy={detail ? undefined : true}>
        {!detail && !textLength && <p className="ag-empty">提交分析后，阶段一 / 阶段二的思考会在这里实时滚动，结论直接生成行动卡。</p>}
        {detail && <p className="ag-stream-state"><b>{RUN_STATE_LABEL[detail.state]}</b>
          {elapsed !== null && <> · <b className="ag-mono ag-timer" data-testid="agent-elapsed">{elapsed.toFixed(1)}s</b></>}
          {detail.is_incremental && <> · 增量 +{detail.new_bars_count} 根</>}
          {detail.gate_short_circuited && <> · <b className="ag-warn">阶段二已本地短路</b></>}</p>}
        {conclusionFirst && execCard}
        <Thinking title="阶段一 · 思考" text={live.stage1Thinking} zen={zen} streaming={s1Streaming && !demo} />
        <Thinking title="阶段二 · 思考" text={live.stage2Thinking} zen={zen} streaming={s2Streaming && !demo} />
        {!conclusionFirst && execCard}
        {showEvents && <ol className="ag-events">{events.map((e) => <li key={e.seq} className={`is-${e.kind.toLowerCase()}`}>{maskPrices(e.text, zen)}</li>)}</ol>}
        {detail?.followups.map((turn) => <section key={turn.id} className="ag-turn">
          <p className="ag-turn-q"><b>追问 {turn.turn}</b>{maskPrices(turn.question, zen)}
            {turn.refreshed_snapshot && <span className="ag-tag is-fresh" data-testid="agent-turn-refreshed">已结合最新盘面 (+{turn.new_closed_bars} 根)</span>}</p>
          {turn.reasoning && <details><summary>思考过程</summary><pre>{maskPrices(turn.reasoning, zen)}</pre></details>}
          <div className="ag-turn-a"><KRefText text={turn.answer_md} zen={zen} onFocus={turn.refreshed_snapshot && turn.new_closed_bars > 0 ? null : onFocus} /></div>
        </section>)}
        {chatLive && <section className="ag-turn is-streaming" data-testid="agent-chat-live">
          <p className="ag-turn-q"><b>追问 {(detail?.followups.length ?? 0) + 1} · 生成中</b>{maskPrices(chatLive.question, zen)}</p>
          {chatLive.reasoning && <details open><summary>思考过程</summary><pre>{maskPrices(chatLive.reasoning, zen)}</pre></details>}
          {chatLive.answer && <div className="ag-turn-a">{maskPrices(chatLive.answer, zen)}</div>}
        </section>}
      </div>
      {zen ? (
        <div className="ag-chat">
          <p className="ag-chat-lock" data-testid="agent-chat-zen-lock"><Lock size={13} aria-hidden="true" />隐私模式下已隐藏追问输入框，防止草稿金额留存页面</p>
        </div>
      ) : (
        <form className="ag-chat" onSubmit={submit}>
          {demo && <p className="ag-chat-lock"><Lock size={13} aria-hidden="true" />回放模式已锁定追问</p>}
          {canChat && !demo && <fieldset className="ag-quick" aria-label="快捷追问">
            {QUICK_QUESTIONS.map((q) => <button key={q} type="button" className="ag-chip" disabled={chatSending}
              onClick={() => setMessage(q)} data-testid="agent-quick-question">{q}</button>)}
          </fieldset>}
          <textarea className="ag-input" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} disabled={demo || !canChat || chatSending}
            aria-label="追问内容"
            placeholder={canChat ? '基于本次快照追问，例如：如果 K1 收在 EMA20 下方，计划怎么调整？（Ctrl/⌘ + Enter 发送）' : '分析完成后可连续追问'} data-testid="agent-chat-input"
            onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void send(message); } }} />
          <button type="submit" className="ag-btn is-primary" disabled={demo || !canChat || chatSending || !message.trim()} data-testid="agent-chat-send">
            {chatSending ? <Loader2 size={14} className="ag-spin" aria-hidden="true" /> : <Send size={14} aria-hidden="true" />}发送
          </button>
          <label className="ag-check ag-chat-refresh" title="发送前把分析之后新收盘的 K 线一并交给模型（refresh_snapshot）">
            <input type="checkbox" checked={refresh} onChange={(e) => setRefresh(e.target.checked)} disabled={demo || !canChat} data-testid="agent-chat-refresh" />附带最新盘面变化
          </label>
          {error && <p className="ag-error" role="alert">{maskPrices(error, zen)}</p>}
        </form>
      )}
    </div>
  );
}
