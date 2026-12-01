import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowDown, ArrowUp, Layers3, Pencil, RefreshCw, Target } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { api } from '../../contracts/api';
import type { HoldingPosition, HoldingStatus } from '../../contracts/types';
import { PrivacyEditNotice } from '../statistics/shared/PrivacyEditNotice';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import { AccountBar } from './AccountBar';
import { add, normalizeDecimal, sign, sum } from './lib/decimal';
import { dateTime, dayET, errorText, money, pct, price, quantity, signedMoney, tone } from './lib/format';
import { useLoader, useStockAccounts } from './lib/hooks';
import { Empty, Modal, Notice, PageHead, Segmented, Skeleton, TableRegion } from './ui';

const keyOf = (h: HoldingPosition) => `${h.account_id}:${h.symbol}`;

export function StockHoldingsPage() {
  const { prefs } = useAppShell();
  const zen = prefs.zen_mode;
  const accounts = useStockAccounts();
  const [status, setStatus] = useState<HoldingStatus>('OPEN');
  const filter = accounts.selected ? { account_id: accounts.selected, status } : { status };
  const holdings = useLoader(`holdings:${accounts.selected}:${status}`, (signal) => api.getHoldings(filter, signal));
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [quoteFor, setQuoteFor] = useState<HoldingPosition | null>(null);
  const rows = holdings.data ?? [];
  const detail = rows.find((h) => keyOf(h) === detailKey) ?? null;
  const merged = !accounts.selected && accounts.accounts.length > 1;
  const accountName = (id: string) => accounts.accounts.find((a) => a.id === id)?.name ?? id;

  const totals = useMemo(() => {
    const open = holdings.data ?? [];
    const priced = open.every((h) => h.market_value != null);
    return {
      cost: sum(open.map((h) => h.cost_basis)),
      market: priced ? sum(open.map((h) => h.market_value ?? '0')) : null,
      unrealized: priced ? sum(open.map((h) => h.unrealized_pnl ?? '0')) : null,
      realized: sum(open.map((h) => h.realized_pnl)),
      dividends: sum(open.map((h) => h.net_dividends)),
    };
  }, [holdings.data]);

  return (
    <section className="pf-page" aria-labelledby="page-title">
      <PageHead title="持仓明细" description="FIFO 成本批次、计划止损/目标位与离线手动改价。点击任意持仓行查看税批与计划。"
        actions={<button type="button" className="pf-btn" onClick={holdings.reload}><RefreshCw size={14} aria-hidden="true" />重新计算</button>} />
      <AccountBar />
      <div className="pf-card">
        <div className="pf-card-head">
          <Segmented label="持仓状态" value={status} onChange={(v) => { setStatus(v); setDetailKey(null); }}
            options={[{ value: 'OPEN', label: '当前持仓 (OPEN)' }, { value: 'CLOSED', label: '已清仓历史 (CLOSED)' }]} />
          <p>{status === 'OPEN' ? '最新价来源：STOOQ / YAHOO 公开收盘价，MANUAL 为手动改价；无行情时沿用最近成交价。' : '已全部卖出的标的，保留已实现盈亏与累计股息。'}</p>
        </div>
        {holdings.error && <Notice tone="error" title="持仓加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={holdings.reload}>重试</button>}>{holdings.error}</Notice>}
        {holdings.loading && !holdings.data && <Skeleton />}
        {holdings.data && rows.length === 0 && <Empty title={status === 'OPEN' ? '暂无持仓' : '暂无已清仓标的'}>在「交易数据」录入买入流水后自动生成 FIFO 批次。</Empty>}
        {rows.length > 0 && status === 'OPEN' && <TableRegion label="当前持仓表">
          <table className="pf-table">
            <thead><tr>
              <th scope="col">代码 / 名称</th>
              {merged && <th scope="col">账户</th>}
              <th scope="col" className="num">股数</th>
              <th scope="col" className="num">FIFO 均价</th>
              <th scope="col" className="num">总成本</th>
              <th scope="col" className="num">最新价</th>
              <th scope="col" className="num">市值</th>
              <th scope="col" className="num">权重</th>
              <th scope="col" className="num">未实现盈亏</th>
              <th scope="col" className="num">已实现</th>
              <th scope="col" className="num">净分红</th>
              <th scope="col" className="num">距止损 / 目标</th>
            </tr></thead>
            <tbody>
              {rows.map((h) => (
                <tr key={keyOf(h)} className="is-clickable" onClick={() => setDetailKey(keyOf(h))}>
                  <th scope="row">
                    <button type="button" className="pf-row-btn pf-sym" onClick={(e) => { e.stopPropagation(); setDetailKey(keyOf(h)); }}>
                      {h.symbol}<small>{h.name}</small>
                    </button>
                  </th>
                  {merged && <td className="pf-muted">{accountName(h.account_id)}</td>}
                  <td className="num">{quantity(h.qty)}</td>
                  <td className="num">{price(h.avg_cost, zen)}</td>
                  <td className="num">{money(h.cost_basis, zen)}</td>
                  <td className="num">
                    <span className="pf-inline" style={{ justifyContent: 'flex-end' }}>
                      <span>{price(h.latest_price, zen)}</span>
                      <span className={`pf-badge${h.quote?.source === 'MANUAL' ? ' pf-badge--warn' : h.quote ? ' pf-badge--accent' : ''}`}
                        title={h.quote ? `收盘日 ${h.quote.quote_date}` : '暂无行情，沿用最近成交价'}>{h.quote?.source ?? '成交价'}</span>
                      <button type="button" className="pf-icon-btn" aria-label={`手动改价 ${h.symbol}`} title={zen ? '关闭隐私模式后可改价' : '离线手动改价'}
                        disabled={zen} onClick={(e) => { e.stopPropagation(); setQuoteFor(h); }}><Pencil size={13} aria-hidden="true" /></button>
                    </span>
                  </td>
                  <td className="num">{money(h.market_value, zen)}</td>
                  <td className="num">{pct(h.weight_pct, 1)}</td>
                  <td className={`num ${tone(h.unrealized_pnl)}`}>{signedMoney(h.unrealized_pnl, zen)}<br /><small>{pct(h.unrealized_pct, 2, true)}</small></td>
                  <td className={`num ${tone(h.realized_pnl)}`}>{signedMoney(h.realized_pnl, zen)}</td>
                  <td className="num">{money(h.net_dividends, zen)}</td>
                  <td className="num"><Distance stop={h.stop_distance_pct} target={h.target_distance_pct} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr>
              <td colSpan={merged ? 4 : 3}>合计 {rows.length} 个持仓</td>
              <td className="num">{money(totals.cost, zen)}</td>
              <td />
              <td className="num">{money(totals.market, zen)}</td>
              <td />
              <td className={`num ${tone(totals.unrealized)}`}>{signedMoney(totals.unrealized, zen)}</td>
              <td className={`num ${tone(totals.realized)}`}>{signedMoney(totals.realized, zen)}</td>
              <td className="num">{money(totals.dividends, zen)}</td>
              <td />
            </tr></tfoot>
          </table>
        </TableRegion>}
        {rows.length > 0 && status === 'CLOSED' && <TableRegion label="已清仓历史表">
          <table className="pf-table">
            <thead><tr>
              <th scope="col">代码 / 名称</th>
              {merged && <th scope="col">账户</th>}
              <th scope="col" className="num">已实现盈亏</th>
              <th scope="col" className="num">已实现收益率</th>
              <th scope="col" className="num">累计净分红</th>
              <th scope="col" className="num">合计收益</th>
            </tr></thead>
            <tbody>
              {rows.map((h) => {
                const total = add(h.realized_pnl, h.net_dividends);
                return (
                  <tr key={keyOf(h)} className="is-clickable" onClick={() => setDetailKey(keyOf(h))}>
                    <th scope="row"><button type="button" className="pf-row-btn pf-sym" onClick={(e) => { e.stopPropagation(); setDetailKey(keyOf(h)); }}>{h.symbol}<small>{h.name}</small></button></th>
                    {merged && <td className="pf-muted">{accountName(h.account_id)}</td>}
                    <td className={`num ${tone(h.realized_pnl)}`}>{signedMoney(h.realized_pnl, zen)}</td>
                    <td className={`num ${tone(h.realized_pct)}`}>{pct(h.realized_pct, 2, true)}</td>
                    <td className="num">{money(h.net_dividends, zen)}</td>
                    <td className={`num ${tone(total)}`}>{signedMoney(total, zen)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableRegion>}
      </div>
      <HoldingDrawer key={`drawer:${detailKey ?? ''}`} holding={detail} accountName={detail ? accountName(detail.account_id) : ''} zen={zen}
        onClose={() => setDetailKey(null)} onSaved={holdings.reload} onEditQuote={setQuoteFor} />
      <QuoteDialog key={`quote:${quoteFor ? keyOf(quoteFor) : ''}`} holding={quoteFor} zen={zen} onClose={() => setQuoteFor(null)} onSaved={holdings.reload} />
    </section>
  );
}

function Distance({ stop, target }: { stop: string | null; target: string | null }) {
  if (stop == null && target == null) return <span className="pf-muted">未设</span>;
  return <span><span className="is-neg" title="距计划止损价"><ArrowDown size={12} aria-hidden="true" className="pf-dist-icon" />{pct(stop, 1)}</span> / <span className="is-pos" title="距目标价"><ArrowUp size={12} aria-hidden="true" className="pf-dist-icon" />{pct(target, 1)}</span></span>;
}

function QuoteDialog({ holding, zen, onClose, onSaved }: { holding: HoldingPosition | null; zen: boolean; onClose: () => void; onSaved: () => void }) {
  const today = dayET();
  const [date, setDate] = useState(today);
  const [close, setClose] = useState(holding?.latest_price ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lifetime = useEditorLifetime();
  async function submit(event: FormEvent) {
    event.preventDefault();
    const signal = lifetime.current;
    if (!holding || zen || saving || !signal || signal.aborted) return;
    const value = normalizeDecimal(close);
    if (!value || sign(value) <= 0) { setError('收盘价必须是正数'); return; }
    setSaving(true);
    setError(null);
    try {
      await api.updateQuote(holding.symbol, { quote_date: date, close_price: value, currency: 'USD' });
      if (!signal.aborted) { onSaved(); onClose(); }
    } catch (e) {
      if (!signal.aborted) setError(errorText(e));
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }
  return (
    <Modal open={holding !== null} title={`手动改价 · ${holding?.symbol ?? ''}`} subtitle="写入本地行情缓存（MANUAL），离线也可用；公开行情不会覆盖同日手动价。" onClose={onClose}>
      {zen ? <PrivacyEditNotice className="pf-muted" /> : <form className="pf-form" onSubmit={submit}>
        <div className="pf-form-grid">
          <label className="pf-field">收盘日期
            <input type="date" required max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="pf-field">收盘价（USD）
            <input required inputMode="decimal" value={close} onChange={(e) => setClose(e.target.value)} placeholder="例如 182.35" />
          </label>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose}>取消</button>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={saving}>{saving ? '保存中…' : '保存价格'}</button>
        </div>
      </form>}
    </Modal>
  );
}

function HoldingDrawer({ holding, accountName, zen, onClose, onSaved, onEditQuote }: {
  holding: HoldingPosition | null; accountName: string; zen: boolean; onClose: () => void; onSaved: () => void; onEditQuote: (h: HoldingPosition) => void;
}) {
  const [stop, setStop] = useState(holding?.plan?.stop_price ?? '');
  const [target, setTarget] = useState(holding?.plan?.target_price ?? '');
  const [notes, setNotes] = useState(holding?.plan?.notes_md ?? '');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  async function savePlan(event: FormEvent) {
    event.preventDefault();
    if (!holding || zen || saving) return;
    const parse = (raw: string, label: string) => {
      if (raw.trim() === '') return null;
      const v = normalizeDecimal(raw);
      if (!v || sign(v) <= 0) throw new Error(`${label}必须是正数或留空`);
      return v;
    };
    setSaving(true);
    setMessage(null);
    try {
      await api.updatePositionPlan(holding.account_id, holding.symbol, { stop_price: parse(stop, '止损价'), target_price: parse(target, '目标价'), notes_md: notes });
      setMessage({ tone: 'ok', text: '持仓计划已保存，距离百分比已重新计算。' });
      onSaved();
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setSaving(false);
    }
  }

  const h = holding;
  return (
    <Modal open={h !== null} drawer lightDismiss title={h ? `${h.symbol} · ${h.name}` : ''} subtitle={h ? `${accountName} · ${h.status === 'OPEN' ? '持仓中' : '已清仓'}` : undefined} onClose={onClose}>
      {h && <>
        <dl className="pf-dl">
          <div><dt>持有股数</dt><dd>{quantity(h.qty)}</dd></div>
          <div><dt>FIFO 均价</dt><dd>{price(h.avg_cost, zen)}</dd></div>
          <div><dt>总成本</dt><dd>{money(h.cost_basis, zen)}</dd></div>
          <div><dt>最新价 {h.quote && <span className="pf-badge">{h.quote.source}</span>}</dt><dd>{price(h.latest_price, zen)}</dd></div>
          <div><dt>未实现盈亏</dt><dd className={tone(h.unrealized_pnl)}>{signedMoney(h.unrealized_pnl, zen)} <small>{pct(h.unrealized_pct, 2, true)}</small></dd></div>
          <div><dt>已实现 + 净分红</dt><dd className={tone(add(h.realized_pnl, h.net_dividends))}>{signedMoney(add(h.realized_pnl, h.net_dividends), zen)}</dd></div>
        </dl>
        {h.status === 'OPEN' && <div className="pf-actions">
          <button type="button" className="pf-btn pf-btn--sm" disabled={zen} onClick={() => onEditQuote(h)}><Pencil size={13} aria-hidden="true" />手动改价</button>
          {h.quote && <span className="pf-muted">行情日 {h.quote.quote_date} · 更新于 {dateTime(h.quote.updated_at)}</span>}
        </div>}
        <section aria-labelledby="lots-title" style={{ display: 'grid', gap: '.5rem' }}>
          <h2 id="lots-title" className="pf-section-title"><Layers3 size={15} aria-hidden="true" />FIFO 成本批次（Tax Lots）</h2>
          {h.lots.length === 0 ? <p className="pf-muted">已无剩余批次（全部按 FIFO 卖出）。</p> : <TableRegion label="FIFO 成本批次">
            <table className="pf-table">
              <thead><tr>
                <th scope="col">开仓时间（美东）</th>
                <th scope="col" className="num">初始股数</th>
                <th scope="col" className="num">剩余股数</th>
                <th scope="col" className="num">批次成本</th>
                <th scope="col" className="num">单位成本</th>
              </tr></thead>
              <tbody>{h.lots.map((lot) => (
                <tr key={lot.id}>
                  <td>{dateTime(lot.opened_at)}</td>
                  <td className="num">{quantity(lot.original_qty)}</td>
                  <td className="num">{quantity(lot.remaining_qty)}</td>
                  <td className="num">{money(lot.cost_basis, zen)}</td>
                  <td className="num">{price(lot.unit_cost, zen)}</td>
                </tr>
              ))}</tbody>
            </table>
          </TableRegion>}
        </section>
        <section aria-labelledby="plan-title" style={{ display: 'grid', gap: '.5rem' }}>
          <h2 id="plan-title" className="pf-section-title"><Target size={15} aria-hidden="true" />持仓计划</h2>
          {zen ? <PrivacyEditNotice className="pf-muted" /> : <form className="pf-form" onSubmit={savePlan}>
            <div className="pf-form-grid">
              <label className="pf-field">计划止损价（USD）
                <input inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value)} placeholder="留空表示未设" />
                <small>当前距离 {pct(h.stop_distance_pct, 2)}</small>
              </label>
              <label className="pf-field">目标价（USD）
                <input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="留空表示未设" />
                <small>当前距离 {pct(h.target_distance_pct, 2)}</small>
              </label>
              <label className="pf-field pf-field--wide">持仓计划笔记（Markdown）
                <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="买入逻辑、加减仓条件、失效信号…" />
              </label>
            </div>
            {message && <Notice tone={message.tone}>{message.text}</Notice>}
            <div className="pf-dialog-foot">
              {h.plan && <span className="pf-muted" style={{ marginInlineEnd: 'auto' }}>上次保存 {dateTime(h.plan.updated_at)}</span>}
              <button type="submit" className="pf-btn pf-btn--primary" disabled={saving}>{saving ? '保存中…' : '保存计划'}</button>
            </div>
          </form>}
        </section>
      </>}
    </Modal>
  );
}
