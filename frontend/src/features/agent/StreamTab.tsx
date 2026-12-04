import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Loader2, Lock, Send } from 'lucide-react';
import type { AgentRunDetail } from '../../contracts/types';
import { MARKET_STATE_LABEL, DIRECTION_LABEL, ORDER_TYPE_LABEL, RUN_STATE_LABEL } from './agentLabels';
import type { AgentRunEntry, ChatLive, LiveText } from './agentStore';
import { maskPrices } from './privacy';

interface Props {
  detail: AgentRunDetail | null; live: LiveText; chatLive: ChatLive | null; events: AgentRunEntry['events']; zen: boolean;
  demo: boolean; canChat: boolean; onSend: (message: string) => Promise<void>;
}

function Block({ title, text, zen, tone }: { title: string; text: string; zen: boolean; tone: 'think' | 'answer' }) {
  if (!text) return null;
  return <section className={`ag-stream-block is-${tone}`}><h4>{title}</h4><pre>{maskPrices(text, zen)}</pre></section>;
}

/** 实时流 & 对话: both stages' reasoning and output as they stream, stage summaries, then multi-turn follow-ups. */
export function StreamTab({ detail, live, chatLive, events, zen, demo, canChat, onSend }: Props) {
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const chatLen = (chatLive?.reasoning.length ?? 0) + (chatLive?.answer.length ?? 0);
  const textLength = live.stage1Thinking.length + live.stage1Content.length + live.stage2Thinking.length + live.stage2Content.length + chatLen;
  const turns = detail?.followups.length ?? 0;

  // Never keep plaintext draft text in React state or DOM once privacy mode turns on.
  useEffect(() => { if (zen) { setMessage(''); setError(null); } }, [zen]);

  // Follow the newest text while the reader is near the bottom.
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }, [textLength, turns, events.length]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (!text || zen || sending || demo || !canChat) return;
    setSending(true); setError(null);
    try { await onSend(text); setMessage(''); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setSending(false); }
  }

  const s1 = detail?.stage1, s2 = detail?.stage2;
  return (
    <div className="ag-stream">
      <div className="ag-stream-scroll" ref={scroller} aria-live="polite" aria-busy={detail ? undefined : true}>
        {!detail && !textLength && <p className="ag-empty">提交分析后，阶段一 / 阶段二的思考与输出会在这里实时滚动。</p>}
        {detail && <p className="ag-stream-state">状态 <b>{RUN_STATE_LABEL[detail.state]}</b>{detail.is_incremental && <> · 增量 +{detail.new_bars_count} 根</>}
          {detail.gate_short_circuited && <> · <b className="ag-warn">阶段二已本地短路</b></>}</p>}
        <Block title="阶段一 · 思考" text={live.stage1Thinking} zen={zen} tone="think" />
        <Block title="阶段一 · 输出" text={live.stage1Content} zen={zen} tone="answer" />
        {s1 && <dl className="ag-mini-summary"><div><dt>盘面</dt><dd>{MARKET_STATE_LABEL[s1.market_state]}</dd></div>
          <div><dt>方向</dt><dd>{DIRECTION_LABEL[s1.direction]}</dd></div><div><dt>闸门</dt><dd>{s1.gate_result === 'wait' ? '等待' : '通过'}</dd></div>
          {s1.risk_warning && <div className="is-wide"><dt>风险</dt><dd>{maskPrices(s1.risk_warning, zen)}</dd></div>}</dl>}
        <Block title="阶段二 · 思考" text={live.stage2Thinking} zen={zen} tone="think" />
        <Block title="阶段二 · 输出" text={live.stage2Content} zen={zen} tone="answer" />
        {s2 && <dl className="ag-mini-summary"><div><dt>订单</dt><dd>{ORDER_TYPE_LABEL[s2.decision.order_type]}</dd></div>
          <div><dt>终点</dt><dd>{maskPrices(s2.terminal.label, zen)}</dd></div></dl>}
        {events.length > 0 && <ol className="ag-events">{events.map((e) => <li key={e.seq} className={`is-${e.kind.toLowerCase()}`}>{maskPrices(e.text, zen)}</li>)}</ol>}
        {detail?.followups.map((turn) => <section key={turn.id} className="ag-turn">
          <p className="ag-turn-q"><b>追问 {turn.turn}</b>{maskPrices(turn.question, zen)}</p>
          {turn.reasoning && <details><summary>思考过程</summary><pre>{maskPrices(turn.reasoning, zen)}</pre></details>}
          <pre className="ag-turn-a">{maskPrices(turn.answer_md, zen)}</pre>
        </section>)}
        {chatLive && <section className="ag-turn is-streaming" data-testid="agent-chat-live">
          <p className="ag-turn-q"><b>追问 {(detail?.followups.length ?? 0) + 1} · 生成中</b>{maskPrices(chatLive.question, zen)}</p>
          {chatLive.reasoning && <details open><summary>思考过程</summary><pre>{maskPrices(chatLive.reasoning, zen)}</pre></details>}
          {chatLive.answer && <pre className="ag-turn-a">{maskPrices(chatLive.answer, zen)}</pre>}
        </section>}
      </div>
      {zen ? (
        <div className="ag-chat">
          <p className="ag-chat-lock" data-testid="agent-chat-zen-lock"><Lock size={13} aria-hidden="true" />隐私模式下已隐藏追问输入框，防止草稿金额留存页面</p>
        </div>
      ) : (
        <form className="ag-chat" onSubmit={submit}>
          {demo && <p className="ag-chat-lock"><Lock size={13} aria-hidden="true" />回放模式已锁定追问</p>}
          <textarea className="ag-input" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} disabled={demo || !canChat || sending}
            placeholder={canChat ? '基于本次快照追问，例如：如果 K1 收在 EMA20 下方，计划怎么调整？' : '分析完成后可连续追问'} data-testid="agent-chat-input"
            onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void submit(e); }} />
          <button type="submit" className="ag-btn is-primary" disabled={demo || !canChat || sending || !message.trim()} data-testid="agent-chat-send">
            {sending ? <Loader2 size={14} className="ag-spin" aria-hidden="true" /> : <Send size={14} aria-hidden="true" />}发送
          </button>
          {error && <p className="ag-error" role="alert">{maskPrices(error, zen)}</p>}
        </form>
      )}
    </div>
  );
}
