import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { CandlestickChart, CircleDollarSign, History, Layers3, Minus, Pencil, Plus, Target } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { api } from '../../contracts/api';
import type { HoldingPosition, StockAccount, StockActivity, StockActivityInput, StockQuotePoint } from '../../contracts/types';
import { Markdown } from '../journal/Markdown';
import { PrivacyEditNotice } from '../statistics/shared/PrivacyEditNotice';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import { ActivityEditor, DryRunImpact } from './ActivityEditor';
import { usePalette } from './charts';
import { StockPriceRuler, rulerDistances } from './StockPriceRuler';
import { StockTimeChart } from './StockTimeChart';
import type { TimeMarker, TimeSeriesSpec } from './StockTimeChart';
import { activityLabels } from './useActivityDraft';
import type { DraftPreset } from './useActivityDraft';
import { add, compare, mul, normalizeDecimal, round, sign, sub, sum } from './lib/decimal';
import { dateTime, dayET, errorText, fpct, money, pct, price, price2, quantity, signedMoney, tone } from './lib/format';
import { bumpStockRevision, useLoader, useStockRevision } from './lib/hooks';
import { daysBetween, num } from './lib/series';
import { Notice, Skeleton, TableRegion } from './ui';

export type QuickKind = 'buy' | 'sell' | 'dividend' | 'quote';

const quickLabels: Record<QuickKind, string> = { buy: '加仓', sell: '减仓', dividend: '记分红', quote: '更新收盘价' };

/** Four-zone inline dossier for one position: tax lots, plan, price chart, timeline. */
export function HoldingDossier({ holding, accounts, accountName, labelSuffix = '', zen, stopAlert, action, onAction, focusPlan }: {
  holding: HoldingPosition;
  accounts: StockAccount[];
  accountName: string;
  /** Disambiguates the region name when the same symbol is held in several accounts. */
  labelSuffix?: string;
  zen: boolean;
  stopAlert: number;
  action: QuickKind | null;
  onAction: (kind: QuickKind | null) => void;
  focusPlan: boolean;
}) {
  const { navigate } = useAppShell();
  const rev = useStockRevision();
  const h = holding;
  const open = h.status === 'OPEN';
  const from = h.first_opened_at ? shiftDays(dayET(h.first_opened_at), -21) : undefined;
  const quotes = useLoader(`dq:${h.symbol}:${from ?? ''}:${rev}`, (signal) => api.listQuotes({ symbols: h.symbol, adjust: 'splits', ...(from ? { date_from: from } : {}) }, signal));
  const timeline = useLoader(`dt:${h.account_id}:${h.symbol}:${rev}`, (signal) => api.listStockActivities({ account_id: h.account_id, symbol: h.symbol, limit: 200 }, signal));
  const [planDraft, setPlanDraft] = useState({ stop: h.plan?.stop_price ?? '', target: h.plan?.target_price ?? '' });
  const heldDays = h.first_opened_at ? daysBetween(dayET(h.first_opened_at), h.status === 'CLOSED' && h.last_activity_at ? dayET(h.last_activity_at) : dayET()) : null;
  const activities = timeline.data?.activities ?? [];
  const flows = useMemo(() => {
    const buys = activities.filter((a) => a.activity_type === 'BUY' || a.activity_type === 'DRIP');
    const sells = activities.filter((a) => a.activity_type === 'SELL');
    return { cost: sum(buys.map((a) => a.net_amount.replace('-', ''))), proceeds: sum(sells.map((a) => a.net_amount)) };
  }, [activities]);

  const preset = (kind: QuickKind): DraftPreset => {
    const base = { account_id: h.account_id, symbol: h.symbol, price: h.latest_price ? round(h.latest_price, 2) : '', fee: '0' };
    if (kind === 'sell') return { ...base, type: 'SELL', qty: h.qty };
    if (kind === 'dividend') return { account_id: h.account_id, symbol: h.symbol, type: 'DIVIDEND' };
    return { ...base, type: 'BUY' };
  };

  return (
    <section className="pf-dossier" aria-labelledby={`dossier-title-${h.account_id}-${h.symbol}`}>
      <h2 id={`dossier-title-${h.account_id}-${h.symbol}`} className="pf-sr">{`${h.symbol} 持仓档案${labelSuffix}`}</h2>
      <div className="pf-dossier-bar">
        {open && <div className="pf-quick" role="group" aria-label={`${h.symbol} 快捷操作`}>
          {([['buy', Plus], ['sell', Minus], ['dividend', CircleDollarSign], ['quote', Pencil]] as const).map(([kind, Icon]) => (
            <button key={kind} type="button" className="pf-btn pf-btn--sm" aria-pressed={action === kind} disabled={zen}
              onClick={() => onAction(action === kind ? null : kind)}><Icon size={13} aria-hidden="true" />{quickLabels[kind]}</button>
          ))}
        </div>}
        <span className="pf-dossier-facts">
          {accountName} · {heldDays != null ? `持有 ${heldDays} 天` : '—'} · {open ? `${h.lots.length} 个税批` : `已于 ${h.last_activity_at ? dayET(h.last_activity_at) : '—'} 清仓`}
          {h.quote && ` · 收盘 ${h.quote.quote_date} ${h.quote.source}`}
          {!open && timeline.data && <> · 买入 {money(flows.cost, zen)} · 回笼 {money(flows.proceeds, zen)}</>}
        </span>
      </div>
      {open && action && action !== 'quote' && <ActivityEditor key={`${action}:${rev}`} activity={null} preset={preset(action)} accounts={accounts} defaultAccount={h.account_id}
        zen={zen} variant="quick" regionLabel={`${quickLabels[action]} ${h.symbol}`} lockAccount lockSymbol
        types={action === 'buy' ? ['BUY'] : action === 'sell' ? ['SELL'] : ['DIVIDEND', 'TAX']}
        submitLabel={`确认${quickLabels[action]}`} onSaved={() => onAction(null)} onCancel={() => onAction(null)} />}
      {open && action === 'quote' && <QuoteEditor holding={h} zen={zen} onDone={() => onAction(null)} />}
      <div className={`pf-dossier-grid${open ? '' : ' is-closed'}`}>
        {open && <LotsZone holding={h} zen={zen} />}
        {open ? <PlanZone holding={h} zen={zen} stopAlert={stopAlert} draft={planDraft} onDraft={setPlanDraft} autoFocus={focusPlan} />
          : <ReviewZone holding={h} zen={zen} />}
        <ChartZone holding={h} zen={zen} quotes={quotes.data} error={quotes.error} activities={activities} plan={planDraft} />
        <TimelineZone items={timeline.data ? activities : null} error={timeline.error} zen={zen}
          onPick={(id) => navigate('stocks-activities', { params: { focus: id }, preserveParams: true })} />
      </div>
    </section>
  );
}

function shiftDays(day: string, days: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function QuoteEditor({ holding, zen, onDone }: { holding: HoldingPosition; zen: boolean; onDone: () => void }) {
  const today = dayET();
  const [date, setDate] = useState(today);
  const [close, setClose] = useState(holding.latest_price ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lifetime = useEditorLifetime();
  async function submit(event: FormEvent) {
    event.preventDefault();
    const signal = lifetime.current;
    if (zen || saving || !signal || signal.aborted) return;
    const value = normalizeDecimal(close);
    if (!value || sign(value) <= 0) { setError('收盘价必须是正数'); return; }
    setSaving(true);
    setError(null);
    try {
      await api.updateQuote(holding.symbol, { quote_date: date, close_price: value, currency: 'USD' });
      if (signal.aborted) return;
      bumpStockRevision();
      onDone();
    } catch (e) {
      if (!signal.aborted) setError(errorText(e));
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }
  const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onDone(); } };
  if (zen) return <section className="pf-editor pf-editor--quick" aria-label={`手动改价 ${holding.symbol}`}><PrivacyEditNotice className="pf-muted" /></section>;
  return (
    <section className="pf-editor pf-editor--quick" aria-label={`手动改价 ${holding.symbol}`} onKeyDown={onKey}>
      <form className="pf-editor-form" onSubmit={submit}>
        <div className="pf-editor-grid">
          <label className="pf-field">收盘日期
            <input type="date" required max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="pf-field pf-field--num">收盘价（USD）
            <input required inputMode="decimal" value={close} onChange={(e) => setClose(e.target.value)} placeholder="例如 182.35" autoFocus />
          </label>
          <p className="pf-muted pf-editor-note">写入本地行情缓存（MANUAL），离线可用；公开行情与导入不会覆盖同日手动价。</p>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="pf-editor-foot">
          <span className="pf-muted pf-kbd-hint">Esc 收起</span>
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" onClick={onDone}>取消</button>
          <button type="submit" className="pf-btn pf-btn--primary pf-btn--sm" disabled={saving}>{saving ? '保存中…' : '保存价格'}</button>
        </div>
      </form>
    </section>
  );
}

function LotsZone({ holding: h, zen }: { holding: HoldingPosition; zen: boolean }) {
  const today = dayET();
  const [sellQty, setSellQty] = useState('');
  const qty = normalizeDecimal(sellQty);
  // Built once per (qty, price): a fresh timestamp on every render would change the dry-run key and
  // restart the preview whenever the dossier re-renders (e.g. while typing in the plan zone).
  const simInput = useMemo<StockActivityInput | null>(() => qty && sign(qty) > 0 && h.latest_price ? {
    account_id: h.account_id, symbol: h.symbol, activity_type: 'SELL', occurred_at: new Date().toISOString(), qty, price: h.latest_price,
    fee: '0', net_amount: mul(qty, h.latest_price), split_ratio: null, notes_md: '',
  } : null, [qty, h.latest_price, h.account_id, h.symbol]);
  const presets = [['25%', '0.25'], ['50%', '0.5'], ['100%', '1']] as const;
  const first = h.lots[0];
  return (
    <article className="pf-zone pf-zone--lots" aria-labelledby={`lots-${h.account_id}-${h.symbol}`}>
      <h3 id={`lots-${h.account_id}-${h.symbol}`} className="pf-zone-title"><Layers3 size={14} aria-hidden="true" />① 税批 Tax Lots<small>FIFO · ≥365 天为长期（LT）</small></h3>
      {h.lots.length === 0 ? <p className="pf-muted">已无剩余批次。</p> : <TableRegion label={`${h.symbol} FIFO 税批`} className="pf-table-wrap--flat">
        <table className="pf-table pf-table--dense">
          <thead><tr>
            <th scope="col">开仓日</th><th scope="col" className="num">天数</th><th scope="col">期限</th>
            <th scope="col" className="num">剩余 / 初始</th><th scope="col" className="num">单位成本</th><th scope="col" className="num">批次浮盈</th>
          </tr></thead>
          <tbody>{h.lots.map((lot, i) => {
            const days = daysBetween(dayET(lot.opened_at), today);
            const long = days >= 365;
            const value = h.latest_price ? mul(h.latest_price, lot.remaining_qty) : null;
            const pnl = value ? sub(value, lot.cost_basis) : null;
            const pnlPct = pnl && sign(lot.cost_basis) > 0 ? ((num(pnl) ?? 0) / (num(lot.cost_basis) ?? 1)) * 100 : null;
            return (
              <tr key={lot.id} className={i === 0 ? 'is-next' : undefined}>
                <td title={dateTime(lot.opened_at)}>{dayET(lot.opened_at)}</td>
                <td className="num">{days}</td>
                <td><span className={`pf-badge${long ? ' pf-badge--accent' : ''}`}>{long ? 'LT' : 'ST'}</span>{!long && <small className="pf-muted"> 还差 {365 - days} 天</small>}</td>
                <td className="num">{quantity(lot.remaining_qty)} / {quantity(lot.original_qty)}</td>
                <td className="num" title={price(lot.unit_cost, zen)}>{price2(lot.unit_cost, zen)}</td>
                <td className={`num ${tone(pnl)}`}>{signedMoney(pnl, zen)} <small>{fpct(pnlPct, 1, true)}</small></td>
              </tr>
            );
          })}</tbody>
        </table>
      </TableRegion>}
      {first && <div className="pf-sellsim">
        <div className="pf-sellsim-head">
          <span>下次卖出先扣 <b>{dayET(first.opened_at)}</b> 批</span>
          <label className="pf-sellsim-input">卖出股数
            <input inputMode="decimal" value={sellQty} onChange={(e) => setSellQty(e.target.value)} placeholder={quantity(h.qty)} />
          </label>
          <span className="pf-seg pf-seg--sm" role="group" aria-label="卖出比例预设">
            {presets.map(([label, ratio]) => {
              const value = ratio === '1' ? h.qty : trimZeros(round(mul(h.qty, ratio), 4));
              return <button key={label} type="button" aria-pressed={qty != null && compare(qty, value) === 0} onClick={() => setSellQty(value)}>{label}</button>;
            })}
          </span>
        </div>
        {zen ? <PrivacyEditNotice className="pf-muted" /> : simInput
          ? <DryRunImpact input={simInput} activityId={null} zen={zen} compact />
          : <p className="pf-muted">输入股数，按最新收盘价预演 FIFO 扣减与已实现盈亏（只读，不写账本）。</p>}
      </div>}
    </article>
  );
}

function trimZeros(value: string) {
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}

function PlanZone({ holding: h, zen, stopAlert, draft, onDraft, autoFocus }: {
  holding: HoldingPosition; zen: boolean; stopAlert: number; draft: { stop: string; target: string }; onDraft: (d: { stop: string; target: string }) => void; autoFocus: boolean;
}) {
  const [notes, setNotes] = useState(h.plan?.notes_md ?? '');
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const lifetime = useEditorLifetime();
  const stopRef = useRef<HTMLInputElement>(null);
  const zoneRef = useRef<HTMLElement>(null);
  const saved = { stop: h.plan?.stop_price ?? '', target: h.plan?.target_price ?? '', notes: h.plan?.notes_md ?? '' };
  const dirty = draft.stop !== saved.stop || draft.target !== saved.target || notes !== saved.notes;
  useEffect(() => {
    if (!autoFocus) return;
    zoneRef.current?.scrollIntoView({ block: 'nearest' });
    stopRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  const stop = normalizeDecimal(draft.stop), target = normalizeDecimal(draft.target);
  const ruler = { stop, avg: h.avg_cost, price: h.latest_price, target };
  const { stopPct, targetPct } = rulerDistances(ruler);
  const priceN = num(h.latest_price), stopN = num(stop), targetN = num(target);
  const reward = priceN != null && stopN != null && targetN != null && priceN > stopN ? (targetN - priceN) / (priceN - stopN) : null;
  const stopLoss = stop && h.latest_price ? mul(sub(stop, h.latest_price), h.qty) : null;
  const weight = num(h.portfolio_weight_pct);
  const lossOfNav = weight != null && stopPct != null ? (weight * stopPct) / 100 : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    const signal = lifetime.current;
    if (zen || saving || !signal || signal.aborted) return;
    const parse = (raw: string, label: string) => {
      if (raw.trim() === '') return null;
      const v = normalizeDecimal(raw);
      if (!v || sign(v) <= 0) throw new Error(`${label}必须是正数或留空`);
      return v;
    };
    setSaving(true);
    setMessage(null);
    try {
      await api.updatePositionPlan(h.account_id, h.symbol, { stop_price: parse(draft.stop, '止损价'), target_price: parse(draft.target, '目标价'), notes_md: notes });
      if (signal.aborted) return;
      setMessage({ tone: 'ok', text: '计划已保存，距离百分比已重算。' });
      bumpStockRevision();
    } catch (e) {
      if (!signal.aborted) setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }
  const revert = () => { onDraft({ stop: saved.stop, target: saved.target }); setNotes(saved.notes); setMessage(null); };
  const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && dirty) { event.stopPropagation(); revert(); } };

  return (
    <article className="pf-zone pf-zone--plan" ref={zoneRef} aria-labelledby={`plan-${h.account_id}-${h.symbol}`}>
      <h3 id={`plan-${h.account_id}-${h.symbol}`} className="pf-zone-title"><Target size={14} aria-hidden="true" />② 计划 Plan
        {dirty && !zen && <span className="pf-dirty" title="有未保存的修改（Esc 撤销）">未保存</span>}</h3>
      <StockPriceRuler input={ruler} symbol={h.symbol} alertPct={stopAlert} />
      {zen ? <PrivacyEditNotice className="pf-muted" /> : <form className="pf-form" onSubmit={save} onKeyDown={onKey}>
        <div className="pf-plan-grid">
          <label className="pf-field">计划止损价（USD）
            <input ref={stopRef} inputMode="decimal" value={draft.stop} onChange={(e) => onDraft({ ...draft, stop: e.target.value })} placeholder="留空表示未设" />
            <small>距现价 {fpct(stopPct, 2, true)}</small>
          </label>
          <label className="pf-field">目标价（USD）
            <input inputMode="decimal" value={draft.target} onChange={(e) => onDraft({ ...draft, target: e.target.value })} placeholder="留空表示未设" />
            <small>距现价 {fpct(targetPct, 2, true)}</small>
          </label>
        </div>
        <dl className="pf-plan-facts">
          <div><dt>盈亏比</dt><dd className={reward != null && reward >= 2 ? 'is-pos' : reward != null && reward < 1 ? 'is-warn' : ''}>{reward == null ? '—' : reward.toFixed(2)}</dd></div>
          <div><dt>触发止损预计</dt><dd className={tone(stopLoss)}>{signedMoney(stopLoss, zen)}</dd></div>
          <div><dt>占净值</dt><dd className="is-neg">{fpct(lossOfNav, 2, true)}</dd></div>
        </dl>
        <div className="pf-thesis">
          <div className="pf-thesis-head">
            <span>Thesis（Markdown）</span>
            <span className="pf-seg pf-seg--sm" role="group" aria-label="笔记视图">
              <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>编辑</button>
              <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>预览</button>
            </span>
          </div>
          {preview ? <div className="pf-md">{notes.trim() ? <Markdown source={notes} /> : <p className="pf-muted">还没有笔记。</p>}</div>
            : <textarea aria-label="持仓计划笔记（Markdown）" value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="买入逻辑、加减仓条件、失效信号…" />}
        </div>
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        <div className="pf-editor-foot">
          {h.plan && <span className="pf-muted pf-kbd-hint">上次保存 {dateTime(h.plan.updated_at)}</span>}
          {dirty && <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" onClick={revert}>撤销</button>}
          <button type="submit" className="pf-btn pf-btn--primary pf-btn--sm" disabled={saving || !dirty}>{saving ? '保存中…' : '保存计划'}</button>
        </div>
      </form>}
    </article>
  );
}

function ReviewZone({ holding: h, zen }: { holding: HoldingPosition; zen: boolean }) {
  const total = add(h.realized_pnl, h.net_dividends);
  return (
    <article className="pf-zone pf-zone--plan">
      <h3 className="pf-zone-title"><Target size={14} aria-hidden="true" />本次交易复盘</h3>
      <dl className="pf-plan-facts">
        <div><dt>已实现</dt><dd className={tone(h.realized_pnl)}>{signedMoney(h.realized_pnl, zen)}</dd></div>
        <div><dt>收益率</dt><dd className={tone(h.realized_pct)}>{pct(h.realized_pct, 2, true)}</dd></div>
        <div><dt>含股息合计</dt><dd className={tone(total)}>{signedMoney(total, zen)}</dd></div>
      </dl>
      {zen ? <PrivacyEditNotice className="pf-muted" /> : h.plan?.notes_md.trim()
        ? <div className="pf-md"><Markdown source={h.plan.notes_md} /></div>
        : <p className="pf-muted">没有复盘笔记。可在交易数据中为卖出流水补充备注。</p>}
    </article>
  );
}

function ChartZone({ holding: h, zen, quotes, error, activities, plan }: {
  holding: HoldingPosition; zen: boolean; quotes: StockQuotePoint[] | null; error: string | null; activities: StockActivity[]; plan: { stop: string; target: string };
}) {
  const p = usePalette();
  const stop = num(normalizeDecimal(plan.stop)), target = num(normalizeDecimal(plan.target)), avg = num(h.avg_cost);
  const series = useMemo<TimeSeriesSpec[] | null>(() => {
    if (!quotes) return null;
    const data = quotes.map((q) => ({ time: q.quote_date, value: num(q.adjusted_close) }));
    const quoteDays = new Set(data.map((d) => d.time));
    const nearest = (day: string) => {
      if (quoteDays.has(day)) return day;
      const later = data.find((d) => d.time >= day);
      return later?.time ?? day;
    };
    const markers: TimeMarker[] = activities.flatMap((a): TimeMarker[] => {
      const day = nearest(dayET(a.occurred_at));
      const q = a.qty ? trimZeros(round(a.qty, 2)) : '';
      if (a.activity_type === 'BUY' || a.activity_type === 'DRIP') return [{ time: day, position: 'belowBar', shape: 'arrowUp', color: p.positive, text: `${a.activity_type === 'DRIP' ? 'R' : 'B'}${q}` }];
      if (a.activity_type === 'SELL') return [{ time: day, position: 'aboveBar', shape: 'arrowDown', color: p.negative, text: `S${q}` }];
      if (a.activity_type === 'DIVIDEND') return [{ time: day, position: 'aboveBar', shape: 'circle', color: p.dividend, text: 'D' }];
      if (a.activity_type === 'SPLIT') return [{ time: day, position: 'aboveBar', shape: 'square', color: p.accent, text: `×${a.split_ratio ?? ''}` }];
      return [];
    });
    const lines = [
      ...(avg != null && h.status === 'OPEN' ? [{ price: avg, color: p.quiet, title: '均价', dashed: true }] : []),
      ...(stop != null ? [{ price: stop, color: p.negative, title: '止损' }] : []),
      ...(target != null ? [{ price: target, color: p.positive, title: '目标' }] : []),
    ];
    return [{ id: 'px', kind: 'area', color: p.accent, fill: [p.accent + '33', p.accent + '00'], data, format: 'price', width: 2, markers, priceLines: lines, lastValue: true }];
  }, [quotes, activities, p, stop, target, avg, h.status]);
  const first = quotes?.[0], last = quotes?.at(-1);
  const change = first && last ? (((num(last.adjusted_close) ?? 0) / (num(first.adjusted_close) || 1)) - 1) * 100 : null;
  return (
    <article className="pf-zone pf-zone--chart">
      <h3 className="pf-zone-title"><CandlestickChart size={14} aria-hidden="true" />③ 价格与买卖点<small>收盘价（拆股已调整）· ▲ 买 ▼ 卖 ● 股息 ■ 拆股</small></h3>
      {error && <Notice tone="error">{error}</Notice>}
      {!quotes && !error && <Skeleton />}
      {series && (quotes?.length ?? 0) < 2 && <p className="pf-muted">历史收盘价不足两天。可在设置中心「股票组合」回填历史收盘价。</p>}
      {series && (quotes?.length ?? 0) >= 2 && <StockTimeChart series={series} zen={zen} size="md"
        label={`${h.symbol} 收盘价走势，区间涨跌 ${fpct(change, 1, true)}，含 ${activities.length} 条流水标记`} />}
    </article>
  );
}

function TimelineZone({ items, error, zen, onPick }: { items: StockActivity[] | null; error: string | null; zen: boolean; onPick: (id: string) => void }) {
  return (
    <article className="pf-zone pf-zone--timeline">
      <h3 className="pf-zone-title"><History size={14} aria-hidden="true" />④ 时间轴<small>点击定位到交易数据</small></h3>
      {error && <Notice tone="error">{error}</Notice>}
      {!items && !error && <Skeleton />}
      {items && items.length === 0 && <p className="pf-muted">暂无流水。</p>}
      {items && items.length > 0 && <ol className="pf-timeline">
        {items.map((a) => (
          <li key={a.id}>
            <button type="button" onClick={() => onPick(a.id)} title={dateTime(a.occurred_at)}>
              <span className="pf-typetag" data-kind={a.activity_type}><i aria-hidden="true" />{activityLabels[a.activity_type]}</span>
              <time dateTime={a.occurred_at}>{dayET(a.occurred_at)}</time>
              <span className="pf-timeline-desc">{a.activity_type === 'SPLIT' ? `比例 ×${a.split_ratio ?? ''}` : a.qty ? `${quantity(a.qty)} 股 @ ${price2(a.price, zen)}` : a.notes_md.split('\n')[0]}</span>
              <span className={`num ${tone(a.net_amount)}`}>{a.activity_type === 'SPLIT' ? '' : signedMoney(a.net_amount, zen)}</span>
            </button>
          </li>
        ))}
      </ol>}
    </article>
  );
}
