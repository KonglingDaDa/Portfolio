import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { BookOpen, Eraser, Loader2, MessageCircleQuestion, Send } from 'lucide-react';
import { api } from '../../contracts/api';
import type { DayChatTurn, Workbook } from '../../contracts/types';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import { appendTurn, citedTitles, isSendKey, messageProblem, QUICK_PROMPTS, threadKey, threadMatches } from './dayChatModel';
import { describeError, isAbort } from './labels';
import { Markdown } from './Markdown';
import { Notice } from './ui';

export const DAY_CHAT_ANCHOR = 'jr-day-chat';

interface Props { workbook: Workbook; date: string; zen: boolean; hasTrades: boolean }

/** Inline (never a side drawer) multi-turn follow-up chat anchored on this day's ledger evidence. */
export function DayFreeChatCard({ workbook, date, zen, hasTrades }: Props) {
  const key = threadKey(workbook.id, date, zen);
  const lifetime = useEditorLifetime();
  const [turns, setTurns] = useState<DayChatTurn[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [text, setText] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const [clearing, setClearing] = useState(false);
  const currentKey = useRef(key);
  currentKey.current = key;
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setTurns([]); setLoadedKey(null); setLoadError(null); setError(null); setArmed(false); setPending(null); setText('');
    api.getDayChat({ workbook_id: workbook.id, trading_day: date }, controller.signal).then((thread) => {
      if (controller.signal.aborted) return;
      if (!threadMatches(thread, workbook.id, date)) { setLoadError('读取结果不属于当前工作表和日期。'); return; }
      setTurns(thread.turns); setLoadedKey(key);
    }, (reason: unknown) => {
      if (!controller.signal.aborted && !isAbort(reason)) setLoadError(describeError(reason, '读取追问记录'));
    });
    return () => controller.abort();
  }, [workbook.id, date, key, reload]);

  const scrollToEnd = useCallback(() => requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: 'nearest' })), []);

  async function send(message: string) {
    const signal = lifetime.current;
    const problem = messageProblem(message);
    if (pending || !signal || signal.aborted) return;
    if (problem) { setError(problem); return; }
    const sentKey = key;
    setPending(message.trim()); setError(null); setArmed(false); setText('');
    scrollToEnd();
    try {
      const turn = await api.sendDayChat({ workbook_id: workbook.id, trading_day: date, message: message.trim() }, signal);
      if (signal.aborted || currentKey.current !== sentKey) return;
      // The server latches privacy per task; a reply stored under the other mode belongs to the other thread.
      if (turn.zen_redacted !== zen) { setReload((v) => v + 1); return; }
      setTurns((list) => appendTurn(list, turn));
      scrollToEnd();
    } catch (reason) {
      if (signal.aborted || isAbort(reason) || currentKey.current !== sentKey) return;
      setText((current) => current || message);
      setError(describeError(reason, 'AI 追问'));
    } finally {
      if (!signal.aborted && currentKey.current === sentKey) setPending(null);
    }
  }

  async function clear() {
    const signal = lifetime.current;
    if (!armed) { setArmed(true); return; }
    if (!signal || signal.aborted) return;
    setArmed(false); setClearing(true); setError(null);
    const sentKey = key;
    try {
      await api.clearDayChat({ workbook_id: workbook.id, trading_day: date }, signal);
      if (currentKey.current === sentKey) setTurns([]);
    } catch (reason) {
      if (!signal.aborted && !isAbort(reason)) setError(describeError(reason, '清空对话'));
    } finally {
      if (!signal.aborted) setClearing(false);
    }
  }

  const ready = loadedKey === key;
  const busy = pending !== null || clearing;
  const onSubmit = (event: FormEvent) => { event.preventDefault(); void send(text); };

  return <section id={DAY_CHAT_ANCHOR} tabIndex={-1} className="jr-card jr-chat" data-testid="day-free-chat-card" aria-labelledby="jr-chat-title">
    <header className="jr-chat-head">
      <h2 id="jr-chat-title"><MessageCircleQuestion size={17} aria-hidden="true" />AI 教练 · 自由追问</h2>
      <span className="jr-muted">锚定当日账本、已生成诊断与「我的交易系统」{zen ? ' · 隐私脱敏会话' : ''}</span>
      <span className="jr-spacer" />
      {turns.length > 0 && <button type="button" className={`jr-btn jr-btn-ghost jr-chat-clear${armed ? ' is-armed' : ''}`} data-testid="day-chat-clear" disabled={busy}
        onBlur={() => setArmed(false)} onClick={() => void clear()}>
        {clearing ? <Loader2 className="jr-spin" size={14} aria-hidden="true" /> : <Eraser size={14} aria-hidden="true" />}{armed ? '确认清空本日对话？' : '清空对话'}
      </button>}
    </header>

    {loadError && <Notice tone="error">{loadError} <button type="button" className="jr-link" onClick={() => setReload((v) => v + 1)}>重试</button></Notice>}
    {!ready && !loadError && <p className="jr-muted jr-inline"><Loader2 className="jr-spin" size={15} aria-hidden="true" />正在读取追问记录…</p>}

    {ready && <div className="jr-chat-log" aria-live="polite">
      {turns.length === 0 && !pending && <p className="jr-muted jr-empty-line">{hasTrades ? '对今天的交易有疑问？直接问，或点下方的快捷追问。' : '当日没有交易，教练只能基于你的交易系统与笔记作答。'}</p>}
      {turns.map((turn) => <ChatTurn key={turn.id} turn={turn} zen={zen} />)}
      {pending && <div className="jr-chat-turn">
        <p className="jr-chat-q">{pending}</p>
        <div className="jr-chat-a is-pending" role="status"><Loader2 className="jr-spin" size={15} aria-hidden="true" />教练正在对照账本与交易系统思考…</div>
      </div>}
      <div ref={endRef} />
    </div>}

    {error && <Notice tone="error" onDismiss={() => setError(null)}>{error}</Notice>}

    <section className="jr-chat-quick" aria-label="快捷追问">
      {QUICK_PROMPTS.map((prompt) => <button key={prompt} type="button" className="jr-chip-btn" disabled={busy || !ready} onClick={() => void send(prompt)}>{prompt}</button>)}
    </section>
    <form className="jr-chat-form" onSubmit={onSubmit}>
      <textarea aria-label="向 AI 教练追问" data-testid="day-chat-input" rows={2} value={text} disabled={!ready} maxLength={8000}
        placeholder="问点具体的：第 3 笔为什么不该进？明天开盘第一笔该等什么？（Enter 发送，Shift+Enter 换行）"
        onChange={(event) => { setText(event.target.value); if (error) setError(null); }}
        onKeyDown={(event) => { if (isSendKey({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode })) { event.preventDefault(); void send(text); } }} />
      <button type="submit" className="jr-btn jr-btn-ai" data-testid="day-chat-send" disabled={busy || !ready || !text.trim()}>
        {pending ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}发送
      </button>
    </form>
  </section>;
}

function ChatTurn({ turn, zen }: { turn: DayChatTurn; zen: boolean }) {
  const titles = citedTitles(turn);
  return <article className="jr-chat-turn">
    <p className="jr-chat-q">{turn.question}</p>
    <div className="jr-chat-a">
      <Markdown source={turn.answer_md} numbers={{ zen }} />
      {titles.length > 0 && <section className="jr-chat-cites" aria-label="引用书目章节">
        <span className="jr-muted"><BookOpen size={12} aria-hidden="true" />引用书目章节</span>
        {titles.map((title) => <span key={title} className="jr-chat-cite">{title}</span>)}
      </section>}
      {turn.reasoning_summary && <details className="jr-chat-reason"><summary>查看思考摘要</summary><p>{turn.reasoning_summary}</p></details>}
      <p className="jr-chat-meta">{turn.model}{turn.zen_redacted ? ' · 隐私脱敏' : ''} · {new Date(turn.created_at).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</p>
    </div>
  </article>;
}
