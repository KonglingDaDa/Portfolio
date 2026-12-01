import { useEffect, useRef, useState } from 'react';
import { CheckCheck, Loader2, Sparkles, X } from 'lucide-react';
import { buildDraftPatch, draftRows, patchReview, reviewErrorText } from '../../components/trade/review';
import { TradeAIDraftCard } from '../../components/trade/TradeAIDraftCard';
import { api } from '../../contracts/api';
import type { Trade, TradeAIDraft, TradeDetail, TradeReviewPatch } from '../../contracts/types';
import { fmtETTime, fmtMoney, toneClass } from '../statistics/shared/format';

const CHUNK = 20;

interface Props {
  /** Trades to draft for; the run starts whenever a new non-empty list arrives. */
  trades: readonly Trade[];
  zen: boolean;
  onClose: () => void;
  onAdopted: (trade: TradeDetail) => void;
}

/**
 * ✨ 批量 AI 补标: drafts review fields for the selected trades in chunks, then lets the reviewer adopt each
 * draft field by field (or every blank field at once). Each adoption is a guarded review PATCH.
 */
export function BatchAIDrawer({ trades, zen, onClose, onAdopted }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const open = trades.length > 0;
  const [drafts, setDrafts] = useState<TradeAIDraft[]>([]);
  const [current, setCurrent] = useState<Map<string, Trade>>(new Map());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [bulk, setBulk] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setDrafts([]); setMessage(null);
    setCurrent(new Map(trades.map((trade) => [trade.id, trade])));
    setProgress({ done: 0, total: trades.length });
    void (async () => {
      const notes: string[] = [];
      for (let start = 0; start < trades.length; start += CHUNK) {
        const ids = trades.slice(start, start + CHUNK).map((trade) => trade.id);
        try {
          const result = await api.batchSuggestTrades({ trade_ids: ids }, controller.signal);
          if (controller.signal.aborted) return;
          setDrafts((list) => [...list, ...result.trade_drafts.filter((draft) => ids.includes(draft.trade_id))]);
          if (result.jev_degraded_reason) notes.push(`Jev 降级：${result.jev_degraded_reason}`);
        } catch (reason) {
          if (controller.signal.aborted) return;
          notes.push(reviewErrorText(reason, `第 ${start + 1}–${start + ids.length} 笔起草`));
        }
        setProgress({ done: Math.min(start + CHUNK, trades.length), total: trades.length });
      }
      if (notes.length) setMessage(notes.join('；'));
    })();
    return () => controller.abort();
  }, [open, trades]);

  async function adopt(draft: TradeAIDraft, patch: TradeReviewPatch) {
    const trade = current.get(draft.trade_id);
    if (!trade) throw new Error('这笔交易已不在列表中。');
    const updated = await patchReview(trade, patch);
    setCurrent((map) => new Map(map).set(updated.id, updated));
    setDrafts((list) => list.filter((entry) => entry !== draft));
    onAdopted(updated);
  }

  async function adoptAllBlanks() {
    setBulk(true); setMessage(null);
    let adopted = 0;
    const failures: string[] = [];
    for (const draft of drafts) {
      const trade = current.get(draft.trade_id);
      if (!trade) continue;
      const patch = buildDraftPatch(draftRows(draft, trade), {}, trade);
      if (Object.keys(patch).length === 0) continue;
      try { await adopt(draft, patch); adopted += 1; } catch (reason) { failures.push(`${trade.symbol} ${trade.trading_day}：${reviewErrorText(reason, '采纳')}`); }
    }
    setBulk(false);
    setMessage(`已采纳 ${adopted} 笔的空白字段${failures.length ? `；${failures.length} 笔失败：${failures.join('；')}` : '。已有手写内容的字段保持不变。'}`);
  }

  const running = progress !== null && progress.done < progress.total;
  return (
    <dialog ref={ref} className="ix-drawer ix-ai-drawer" aria-labelledby="ix-ai-drawer-title" onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ix-drawer-body">
        <header>
          <h2 id="ix-ai-drawer-title"><Sparkles size={16} aria-hidden="true" /> 批量 AI 补标 · {trades.length} 笔</h2>
          <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" onClick={onClose} aria-label="关闭"><X size={16} aria-hidden="true" /></button>
        </header>
        <p className="ix-quiet">AI 只起草标签、评级、心得与总结；空白字段默认填入，已有手写内容默认跳过。每笔采纳都带版本号校验，成交腿与截图不受影响。</p>
        {progress && <p className="ix-ai-progress" role="status">
          {running ? <Loader2 size={14} className="ix-spin" aria-hidden="true" /> : <CheckCheck size={14} aria-hidden="true" />}
          {running ? `正在起草 ${progress.done}/${progress.total} 笔…` : `起草完成：${drafts.length} 份草稿待审`}
          <progress max={progress.total} value={progress.done} aria-label="起草进度" />
        </p>}
        {message && <p className="ix-notice" role="status">{message}</p>}
        {drafts.length > 1 && <button type="button" className="ix-btn ix-btn-sm dz-ai-btn" disabled={bulk || running} onClick={() => void adoptAllBlanks()}>
          {bulk ? <Loader2 size={13} className="ix-spin" aria-hidden="true" /> : <CheckCheck size={13} aria-hidden="true" />}全部采纳（只填空白字段）</button>}
        <ol className="ix-ai-list">
          {drafts.map((draft) => {
            const trade = current.get(draft.trade_id);
            if (!trade) return null;
            return <li key={`${draft.trade_id}-${draft.expected_revision ?? 0}`}>
              <p className="ix-ai-trade"><b>{trade.trading_day}</b><span>{fmtETTime(trade.opened_at)} ET</span><b>{trade.symbol}</b>
                <span className={toneClass(trade.net_pnl)}>{fmtMoney(trade.net_pnl, zen)}</span></p>
              <TradeAIDraftCard draft={draft} trade={trade} zen={zen} title="AI 补标草稿" onAdopt={(patch) => adopt(draft, patch)}
                onDismiss={() => setDrafts((list) => list.filter((entry) => entry !== draft))} />
            </li>;
          })}
        </ol>
      </div>
    </dialog>
  );
}
