import { AlertTriangle } from 'lucide-react';
import { entryOrderLabel, openTypeLabel, signalLabel } from '../../components/trade/labels';
import { fmtPrice } from '../statistics/shared/format';
import type { TradeDetail } from '../../contracts/types';
import { decimalSign, durationText, etClock, etClockSeconds, minutesBetween, money, numText, rText, toneClass } from './format';
import { positionStory } from './tradeMath';

interface Props { trade: TradeDetail; zen: boolean; maxQtyThreshold?: string | null; withTags?: boolean }

function Cell({ label, value, sub, tone }: { label: string; value: string; sub?: string | undefined; tone?: string | undefined }) {
  return <div className="jr-cell">
    <dt>{label}</dt>
    <dd className={tone}>{value}{sub && <small>{sub}</small>}</dd>
  </div>;
}

/** 4-column core metrics grid shared by the trade drawer and the day timeline. */
/** `withTags=false` when the caller renders the tag chips right below (02 expanded panel). */
export function TradeMetricsGrid({ trade, zen, withTags = true }: Props) {
  const story = positionStory(trade);
  // QUICK records without a close time store opened_at as the close; that is not a real 0-second hold.
  const minutes = trade.executions.length === 0 && trade.closed_at === trade.opened_at ? null : minutesBetween(trade.opened_at, trade.closed_at);
  return <dl className="jr-metric-grid">
    <Cell label="入场 → 出场均价" value={`${fmtPrice(trade.avg_entry_price, zen)} → ${fmtPrice(trade.avg_exit_price, zen)}`} sub={`${etClock(trade.opened_at)} → ${etClock(trade.closed_at)} ET`} />
    <Cell label="初始止损 / 目标位" value={`${fmtPrice(trade.initial_stop_price, zen)} / ${fmtPrice(trade.target_price, zen)}`}
      sub={trade.planned_r ? `计划 ${rText(trade.planned_r)}` : '计划 R 未记录'} />
    <Cell label="持仓时长" value={durationText(minutes)} sub={`${trade.symbol} · 乘数 ${numText(trade.multiplier_snapshot, 4)}`} />
    <Cell label="手数演变 / 加仓 / 分批出" value={story.firstQty && story.maxQty && story.adds > 0 ? `${numText(story.firstQty, 4)} → ${numText(story.maxQty, 4)} 手` : `${numText(trade.total_qty, 4)} 手`}
      sub={`加仓 ${story.adds} 次 · 出场 ${story.exits} 次`} />
    <Cell label="最深浮亏 MAE" value={rText(trade.mae_r).replace(/^\+/, '')} sub={`价位 ${fmtPrice(trade.mae_price, zen)}`} tone="is-neg" />
    <Cell label="最大浮盈 MFE" value={rText(trade.mfe_r).replace(/^\+/, '')} sub={`价位 ${fmtPrice(trade.mfe_price, zen)}`} tone="is-pos" />
    <Cell label="1R 风险 / 实现 R" value={`${money(trade.initial_risk_1r, zen)} / ${rText(trade.realized_r)}`} sub={trade.is_manual_r ? '手填 R' : '按止损自动计算'} tone={toneClass(trade.realized_r)} />
    <Cell label="信号 K / 入场方式" value={`${trade.signal_bar_quality ? signalLabel(trade.signal_bar_quality) : '—'} / ${trade.entry_order_type ? entryOrderLabel(trade.entry_order_type) : '—'}`} />
    <Cell label="开盘判断 / Market Cycle" value={`${trade.open_type ? openTypeLabel(trade.open_type) : '—'} / ${trade.market_cycle || '—'}`} sub={trade.always_in || '未记录 Always-In'} />
    <Cell label="毛利 / 手续费" value={money(trade.gross_pnl, zen, true)} sub={`手续费 ${money(trade.total_fees, zen)}`} tone={toneClass(trade.gross_pnl)} />
    <Cell label="净盈亏" value={money(trade.net_pnl, zen, true)} tone={toneClass(trade.net_pnl)} />
    {withTags && <Cell label="Setup" value={trade.setup_tags.join(' · ') || '未填 Setup'} />}
    {withTags && <Cell label="错误标签" value={trade.mistake_tags.join(' · ') || '无'} tone={trade.mistake_tags.length ? 'is-neg' : undefined} />}
  </dl>;
}

/** Amber risk strip: splits first entry vs scale-in P&L without truncation (fixes ref. 10/19). */
export function ScaleInWarning({ trade, zen, maxQtyThreshold }: Props) {
  const story = positionStory(trade);
  if (story.adds === 0) return null;
  const near = maxQtyThreshold && story.maxQty ? `（上限 ${numText(maxQtyThreshold, 2)} 手）` : '';
  const losing = story.addsGross != null && decimalSign(story.addsGross) < 0;
  return <p className={`jr-scale-warning${losing ? ' is-danger' : ''}`}>
    <AlertTriangle size={15} aria-hidden="true" />
    <span>
      首仓 {numText(story.firstQty, 4)} 手{story.firstLegGross != null && <> 毛利 <b className={toneClass(story.firstLegGross)}>{money(story.firstLegGross, zen, true)}</b></>}
      ；加仓 {story.adds} 次至 {numText(story.maxQty, 4)} 手{near}
      {story.addsGross != null && <>，加仓部分毛利 <b className={toneClass(story.addsGross)}>{money(story.addsGross, zen, true)}</b></>}
      {losing ? '。加仓在亏钱——检查是否逆势摊平。' : '。确认每次加仓都有新信号与对应止损。'}
    </span>
  </p>;
}

export function ExecutionsTable({ trade, zen }: { trade: TradeDetail; zen: boolean }) {
  if (trade.executions.length === 0) return <p className="jr-muted">快速录入单，无分批成交腿明细。</p>;
  return <section className="jr-table-wrap" aria-label="成交明细（可横向滚动）">
    <table className="jr-table jr-table-compact">
      <thead><tr><th scope="col">时间 (ET)</th><th scope="col">方向</th><th scope="col" className="num">手数</th><th scope="col" className="num">价格</th><th scope="col" className="num">手续费</th><th scope="col">备注</th></tr></thead>
      <tbody>{trade.executions.map((leg) => <tr key={leg.id}>
        <td className="num">{etClockSeconds(leg.executed_at)}</td>
        <td><span className={`jr-pill ${leg.action === 'BUY' ? 'jr-pill-long' : 'jr-pill-short'}`}>{leg.action === 'BUY' ? '买入' : '卖出'}</span></td>
        <td className="num">{numText(leg.qty, 4)}</td>
        <td className="num">{fmtPrice(leg.price, zen)}</td>
        <td className="num">{money(leg.fee, zen)}</td>
        <td>{leg.leg_note || '—'}</td>
      </tr>)}</tbody>
    </table>
  </section>;
}
