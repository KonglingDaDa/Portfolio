import { useEffect, useState } from 'react';
import { ArrowUpRight, Loader2, Pencil, Trash2 } from 'lucide-react';
import { api, attachmentURL } from '../../contracts/api';
import type { TradeDetail } from '../../contracts/types';
import { fmtETDateTime, fmtMoney, fmtPrice, fmtQty, fmtR, holdMinutes, toneClass } from '../statistics/shared/format';
import { errorText } from '../statistics/shared/hooks';
import { AdherenceBadge, ErrorBanner, Loading } from '../statistics/shared/ui';

interface Props { id: string; zen: boolean; onEdit: (id: string) => void; onDeleted: (id: string) => void; onOpenDay: (day: string) => void }

export function TradeDetailPanel({ id, zen, onEdit, onDeleted, onOpenDay }: Props) {
  const [trade, setTrade] = useState<TradeDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [shotFailed, setShotFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api.getTrade(id, controller.signal).then((result) => { if (!controller.signal.aborted && result.id === id) setTrade(result); }, (e: unknown) => { if (!controller.signal.aborted) setError(errorText(e)); });
    return () => controller.abort();
  }, [id]);

  async function remove() {
    if (!armed) { setArmed(true); return; }
    setDeleting(true);
    try { await api.deleteTrade(id); onDeleted(id); } catch (e) { setError(errorText(e)); setDeleting(false); setArmed(false); }
  }

  if (error) return <ErrorBanner message={error} />;
  if (!trade) return <Loading label="正在读取成交明细…" />;
  const [notes] = trade.notes_md.split('<!-- entry-checklist -->');
  const checklist = trade.notes_md.includes('<!-- entry-checklist -->') ? trade.notes_md.split('<!-- entry-checklist -->')[1] ?? '' : '';
  return (
    <div className="ix-detail">
      <div className="ix-detail-grid">
        <dl className="ix-kv ix-kv-4">
          <div><dt>开仓 → 平仓 (ET)</dt><dd>{fmtETDateTime(trade.opened_at)} → {trade.closed_at ? fmtETDateTime(trade.closed_at).slice(-8) : '持仓中'}</dd></div>
          <div><dt>持仓时长</dt><dd>{holdMinutes(trade.opened_at, trade.closed_at)}</dd></div>
          <div><dt>入场 → 出场均价</dt><dd>{fmtPrice(trade.avg_entry_price, zen)} → {fmtPrice(trade.avg_exit_price, zen)}</dd></div>
          <div><dt>初始止损 / 目标</dt><dd>{fmtPrice(trade.initial_stop_price, zen)} / {fmtPrice(trade.target_price, zen)}</dd></div>
          <div><dt>1R 风险</dt><dd>{fmtMoney(trade.initial_risk_1r, zen, false)}</dd></div>
          <div><dt>计划 R / 实际 R</dt><dd>{fmtR(trade.planned_r)} / <span className={toneClass(trade.realized_r)}>{fmtR(trade.realized_r)}</span>{trade.is_manual_r && <small> 手填</small>}</dd></div>
          <div><dt>MAE / MFE</dt><dd>{fmtR(trade.mae_r)} / {fmtR(trade.mfe_r)}</dd></div>
          <div><dt>毛盈亏 / 手续费</dt><dd>{fmtMoney(trade.gross_pnl, zen)} / {fmtMoney(trade.total_fees, zen, false)}</dd></div>
          <div><dt>合约乘数快照</dt><dd>× {fmtQty(trade.multiplier_snapshot)} <small>{trade.raw_symbol}</small></dd></div>
          <div><dt>市场周期 / Always-In</dt><dd>{trade.market_cycle || '—'} / {trade.always_in || '—'}</dd></div>
          <div><dt>执行度</dt><dd><AdherenceBadge value={trade.plan_adherence} /></dd></div>
          <div><dt>来源</dt><dd>{trade.import_batch_id ? <span className="ix-tag">CSV 批次</span> : '手工录入'}</dd></div>
        </dl>
        {trade.screenshot_attachment_id && !shotFailed && <a className="ix-detail-shot" href={attachmentURL(trade.screenshot_attachment_id)} target="_blank" rel="noreferrer">
          <img src={attachmentURL(trade.screenshot_attachment_id)} alt="交易截图" loading="lazy" onError={() => setShotFailed(true)} /></a>}
      </div>

      {trade.executions.length > 0 && <section className="ix-table-wrap" aria-labelledby={`ix-legs-${trade.id}`}>
        <table className="ix-table ix-table-dense">
          <caption id={`ix-legs-${trade.id}`}>原始成交腿 · {trade.executions.length} 条</caption>
          <thead><tr><th scope="col">#</th><th scope="col">成交时间 (ET)</th><th scope="col">方向</th><th scope="col" className="ix-num">手数</th>
            <th scope="col" className="ix-num">价格</th><th scope="col" className="ix-num">手续费</th><th scope="col">备注</th></tr></thead>
          <tbody>{trade.executions.map((e) => <tr key={e.id}>
            <td className="ix-muted">{e.sort_order + 1}</td><td>{fmtETDateTime(e.executed_at)}</td>
            <td><span className={`ix-pill ${e.action === 'BUY' ? 'ix-dir-long' : 'ix-dir-short'}`}>{e.action}</span></td>
            <td className="ix-num">{fmtQty(e.qty)}</td><td className="ix-num">{fmtPrice(e.price, zen)}</td><td className="ix-num">{fmtMoney(e.fee, zen, false)}</td>
            <td className="ix-muted">{e.leg_note || '—'}</td></tr>)}</tbody>
        </table>
      </section>}

      {(notes?.trim() || checklist) && <div className="ix-detail-notes">
        {notes?.trim() && <p>{notes.trim()}</p>}
        {checklist && <pre>{checklist.replace('**入场前自检**', '入场前自检').trim()}</pre>}
      </div>}

      <div className="ix-actions">
        <button type="button" className="ix-btn ix-btn-sm" onClick={() => onEdit(trade.id)}><Pencil size={13} aria-hidden="true" />编辑</button>
        <button type="button" className={`ix-btn ix-btn-sm ix-btn-danger${armed ? ' is-armed' : ''}`} disabled={deleting} onClick={() => void remove()} onBlur={() => setArmed(false)}>
          {deleting ? <Loader2 size={13} className="ix-spin" aria-hidden="true" /> : <Trash2 size={13} aria-hidden="true" />}{armed ? '再次点击确认删除' : '删除'}</button>
        <button type="button" className="ix-link" onClick={() => onOpenDay(trade.trading_day)}>打开 {trade.trading_day} 复盘 <ArrowUpRight size={13} aria-hidden="true" /></button>
      </div>
    </div>
  );
}
