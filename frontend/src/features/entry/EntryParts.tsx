import { useEffect, useRef } from 'react';
import { ArrowDownRight, ArrowUpRight, BookOpenCheck, CheckCircle2, Equal, History, ListPlus, Plus, RotateCcw, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import type { Instrument, RedLines, TradeDetail, TradeSaveResult } from '../../contracts/types';
import { div, parseDec, sign, sub, toFixed, toPlain } from '../statistics/shared/decimal';
import { fmtMoney, fmtPrice, fmtQty, fmtR, toneClass } from '../statistics/shared/format';
import { DirectionBadge, Segmented } from '../statistics/shared/ui';
import type { LegDraft, Preview } from './preview';

const qtyText = (value: string | null) => { const d = parseDec(value); return d ? toPlain(d, 4) : '0'; };
/** The action that opens (`same`) or closes a position in `direction`; null before the first fill. */
const legAction = (direction: Preview['direction'], same: boolean): 'BUY' | 'SELL' | null => {
  if (!direction) return null;
  return (direction === 'LONG') === same ? 'BUY' : 'SELL';
};

/** Remaining open quantity and the action that closes it, from the time-ordered preview. */
export function legBalance(preview: Preview) {
  const open = parseDec(preview.openQty), closed = parseDec(preview.closeQty);
  const remaining = open && closed ? sub(open, closed) : null;
  const closing = legAction(preview.direction, false);
  return { remaining, closing, canFlatten: Boolean(remaining && closing && sign(remaining) > 0) };
}

export function LegsEditor({ legs, inst, zen, preview, onChange, onAdd, onAddAction, onFlatten, onChain, onRemove }: {
  legs: LegDraft[]; inst: Instrument | null; zen: boolean; preview: Preview;
  onChange: (key: number, patch: Partial<LegDraft>) => void; onAdd: () => void; onAddAction: (same: boolean) => void;
  onFlatten: () => void; onChain: (key: number) => void; onRemove: (key: number) => void;
}) {
  const balance = legBalance(preview);
  const opening = legAction(preview.direction, true);
  let balanceState = { tone: '', text: '等待首条成交' };
  if (balance.canFlatten) balanceState = { tone: ' is-open', text: '持仓中 · 可一键配平' };
  else if (preview.direction) balanceState = { tone: ' is-flat', text: '已配平' };
  return (
    <section className="ix-card" aria-labelledby="ix-legs">
      <div className="ix-card-head">
        <div><h2 id="ix-legs"><ListPlus size={17} aria-hidden="true" />分批成交明细</h2>
          <p className="ix-card-sub">首条成交决定方向；同向为加仓，反向为减仓/平仓。手续费留空 = 默认 {fmtMoney(inst?.default_fee_per_unit, zen, false)} × 手数。</p></div>
        <div className="ix-legs-tools">
          <button type="button" className="ix-btn ix-btn-sm" onClick={onAdd}><Plus size={14} aria-hidden="true" />添加一腿</button>
          <button type="button" className="ix-btn ix-btn-sm" disabled={!opening} onClick={() => onAddAction(true)}
            title={opening ? `追加一条 ${opening}` : '先填写首条成交'}><ArrowUpRight size={14} aria-hidden="true" />同向加仓</button>
          <button type="button" className="ix-btn ix-btn-sm" disabled={!opening} onClick={() => onAddAction(false)}
            title={opening ? `追加一条 ${opening === 'BUY' ? 'SELL' : 'BUY'}` : '先填写首条成交'}><ArrowDownRight size={14} aria-hidden="true" />反向减仓</button>
          <button type="button" className="ix-btn ix-btn-sm ix-btn-accent" disabled={!balance.canFlatten} onClick={onFlatten}
            title={balance.canFlatten ? `追加 ${balance.closing} ${qtyText(balance.remaining ? toFixed(balance.remaining, 4) : null)} 手，平掉剩余仓位` : '当前无未平仓位'}>
            <Equal size={14} aria-hidden="true" />一键平仓配平</button>
        </div>
      </div>
      <section className="ix-table-wrap" aria-label="成交明细编辑">
        <table className="ix-table ix-legs-table">
          <thead><tr><th scope="col">#</th><th scope="col">成交时间</th><th scope="col">方向</th><th scope="col" className="ix-num">手数</th>
            <th scope="col" className="ix-num">价格</th><th scope="col" className="ix-num">手续费 $</th><th scope="col">备注</th><th scope="col"><span className="ix-visually-hidden">操作</span></th></tr></thead>
          <tbody>
            {legs.map((l, i) => <tr key={l.key}>
              <td className="ix-muted">{i + 1}</td>
              <td><span className="ix-leg-time">
                <input className="ix-input" type="datetime-local" step="1" aria-label={`第 ${i + 1} 腿时间`} value={l.at} onChange={(e) => onChange(l.key, { at: e.target.value, atEdited: true })} />
                <button type="button" className="ix-btn ix-btn-ghost ix-btn-xs" onClick={() => onChain(l.key)} disabled={i === 0}
                  aria-label={`第 ${i + 1} 腿：接上一腿时间 +1 分钟`} title="接上一腿时间 +1 分钟">+1m</button>
              </span></td>
              <td><Segmented<'BUY' | 'SELL'> label={`第 ${i + 1} 腿方向`} size="sm" value={l.action} onChange={(action) => onChange(l.key, { action })}
                options={[{ value: 'BUY', label: 'BUY', tone: 'positive' }, { value: 'SELL', label: 'SELL', tone: 'negative' }]} /></td>
              <td><input className="ix-input ix-num-input" inputMode="decimal" aria-label={`第 ${i + 1} 腿手数`} value={l.qty} onChange={(e) => onChange(l.key, { qty: e.target.value })} /></td>
              <td><input className="ix-input ix-num-input" inputMode="decimal" aria-label={`第 ${i + 1} 腿价格`} value={l.price} onChange={(e) => onChange(l.key, { price: e.target.value })}
                {...(i === 0 ? { 'data-first-price': '' } : {})} /></td>
              <td><input className="ix-input ix-num-input" inputMode="decimal" aria-label={`第 ${i + 1} 腿手续费`} placeholder="默认" value={l.fee} onChange={(e) => onChange(l.key, { fee: e.target.value })} /></td>
              <td><input className="ix-input" aria-label={`第 ${i + 1} 腿备注`} value={l.note} onChange={(e) => onChange(l.key, { note: e.target.value })} /></td>
              <td><button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" aria-label={`删除第 ${i + 1} 腿`} disabled={legs.length <= 1} onClick={() => onRemove(l.key)}><Trash2 size={14} aria-hidden="true" /></button></td>
            </tr>)}
          </tbody>
        </table>
      </section>
      <dl className={`ix-balance${balanceState.tone}`} aria-label="仓位配平">
        <div><dt>方向</dt><dd>{preview.direction ? <DirectionBadge direction={preview.direction} /> : '—'}</dd></div>
        <div><dt>累计开仓</dt><dd>{qtyText(preview.openQty)} 手 <small>@ {fmtPrice(preview.avgEntry, zen)}</small></dd></div>
        <div><dt>已平仓</dt><dd>{qtyText(preview.closeQty)} 手 <small>@ {fmtPrice(preview.avgExit, zen)}</small></dd></div>
        <div><dt>剩余未平</dt><dd className={balance.canFlatten ? 'ix-warn-text' : ''}>{balance.remaining ? toPlain(balance.remaining, 4) : '0'} 手</dd></div>
        <div><dt>预估净盈亏</dt><dd className={toneClass(preview.net)}>{preview.openQty ? fmtMoney(preview.net, zen) : '—'}</dd></div>
        <div className="ix-balance-state"><dt className="ix-visually-hidden">状态</dt><dd>{balanceState.text}</dd></div>
      </dl>
    </section>
  );
}

/**
 * Live single-trade red-line check: 1R dollar risk against max_single_loss and opening size against
 * max_position_qty, with the largest size that keeps 1R inside the line.
 */
export function RiskGuard({ preview, redLines, zen, manualR }: { preview: Preview; redLines: RedLines | null; zen: boolean; manualR: boolean }) {
  if (!redLines || manualR) return null;
  const risk = parseDec(preview.risk1R), perUnit = parseDec(preview.riskPerUnit);
  const loss = redLines.max_single_loss, size = redLines.max_position_qty;
  const lossLine = loss.enabled ? parseDec(loss.threshold) : null;
  const sizeLine = size.enabled ? parseDec(size.threshold) : null;
  const qty = parseDec(preview.openQty);
  const overLoss = Boolean(risk && lossLine && sign(sub(risk, lossLine)) > 0);
  const overSize = Boolean(qty && sizeLine && sign(sub(qty, sizeLine)) > 0);
  if (!risk && !overSize) return null;
  let suggestion: string | null = null;
  if (overLoss && lossLine && perUnit && sign(perUnit) > 0) {
    const raw = div(lossLine, perUnit, 6);
    const whole = raw ? toFixed(raw, 6).split('.')[0] ?? '0' : '0';
    suggestion = Number(whole) >= 1 ? `建议减至 ≤ ${whole} 手，或收紧止损。` : '即使 1 手也超出红线，请收紧止损或放弃该单。';
  }
  const pct = risk && lossLine && sign(lossLine) > 0 ? div(risk, lossLine, 4) : null;
  if (!overLoss && !overSize) {
    return <p className="ix-risk is-ok" role="status"><ShieldCheck size={15} aria-hidden="true" />
      单笔 1R 风险 {fmtMoney(preview.risk1R, zen, false)}{lossLine ? <> · 红线 {fmtMoney(loss.threshold, zen, false)} 以内{pct ? `（${toFixed({ v: pct.v * 100n, s: pct.s }, 0)}%）` : ''}</> : ' · 单笔亏损红线未启用'}</p>;
  }
  return (
    <div className="ix-risk is-breach" role="alert">
      <ShieldAlert size={17} aria-hidden="true" />
      <div>
        {overLoss && <p><b>当前止损对应 1R 风险 {fmtMoney(preview.risk1R, zen, false)}，已超出单笔红线 {fmtMoney(loss.threshold, zen, false)}。</b> {suggestion}</p>}
        {overSize && <p><b>开仓 {fmtQty(preview.openQty)} 手超过最大持仓红线 {fmtQty(size.threshold)} 手。</b></p>}
        <small>红线在「设置与数据中心 → 纪律红线」维护；超线仍可保存，复盘时会计入违纪。</small>
      </div>
    </div>
  );
}

export function SavedCard({ result, zen, edited, onJournal, onHistory, onContinue, onDismiss }: {
  result: TradeSaveResult; zen: boolean; edited: boolean;
  onJournal: (t: TradeDetail) => void; onHistory: (t: TradeDetail) => void; onContinue: (t: TradeDetail) => void; onDismiss: () => void;
}) {
  const first = result.trades[0];
  const ref = useRef<HTMLDivElement>(null);
  // The form sits far below; bring the follow-up actions into view right after a save.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    element.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    element.focus({ preventScroll: true });
  }, [result]);
  return (
    <div ref={ref} className="ix-saved" role="status" tabIndex={-1}>
      <div className="ix-saved-head">
        <CheckCircle2 size={17} aria-hidden="true" />
        <b>{edited ? '已保存修改' : `已保存 ${result.trades.length} 笔交易`}</b>
        <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm ix-saved-x" onClick={onDismiss}>收起</button>
      </div>
      <ul className="ix-saved-list">
        {result.trades.map((t) => <li key={t.id}>
          <span className="ix-saved-item">
            <b>{t.symbol}</b> · {t.trading_day} · <DirectionBadge direction={t.direction} />
            <b className={toneClass(t.net_pnl)}>{t.closed_at ? fmtMoney(t.net_pnl, zen) : '持仓中'}</b>
            <b className={toneClass(t.realized_r)}>{fmtR(t.realized_r)}</b>
            {t.attachment_count > 0 && <span className="ix-quiet">{t.attachment_count} 张图</span>}
          </span>
          <span className="ix-saved-actions">
            <button type="button" className="ix-btn ix-btn-sm" onClick={() => onJournal(t)}><BookOpenCheck size={14} aria-hidden="true" />去当日复盘批注 ↗</button>
            <button type="button" className="ix-btn ix-btn-sm" onClick={() => onHistory(t)}><History size={14} aria-hidden="true" />在交易历史展开核对 ↗</button>
          </span>
        </li>)}
      </ul>
      {first && <button type="button" className="ix-btn ix-btn-primary ix-btn-sm ix-saved-next" onClick={() => onContinue(first)}>
        <RotateCcw size={14} aria-hidden="true" />保留盘面背景继续记下一笔</button>}
    </div>
  );
}
