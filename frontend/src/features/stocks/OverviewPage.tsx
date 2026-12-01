import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { AlertTriangle, ArrowRight, CircleDashed, Crosshair, Flag, Target, TimerOff } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { InfoTip } from '../../components/ui/InfoTip';
import { api } from '../../contracts/api';
import type { HoldingPosition, StockActivity, StockActivityType, StockAllocation, StockOverview } from '../../contracts/types';
import { EChart, axisBase, divergingColor, escapeHTML, labelOn, tooltipBase, usePalette } from './charts';
import { StockCommandBar, useRecordAction } from './StockCommandBar';
import { StockPriceRuler } from './StockPriceRuler';
import { StockTimeChart } from './StockTimeChart';
import type { TimeMarker, TimeSeriesSpec } from './StockTimeChart';
import { activityLabels } from './useActivityDraft';
import { exposures, holdingKey } from './lib/aggregate';
import type { SymbolExposure } from './lib/aggregate';
import { add, sign, sub } from './lib/decimal';
import { compactMoney, dayET, errorText, fpct, money, pct, pp, quantity, signedMoney, tone } from './lib/format';
import { bumpStockRevision, thresholdsOf, useAssetClasses, useLoader, useStockAccounts, useStockPrefs, useStockRevision } from './lib/hooks';
import type { Thresholds } from './lib/hooks';
import { useStockRange } from './lib/range';
import { benchmarkMissing, drawdownFromReturns, geometricExcess, maxDrawdownSpan, num } from './lib/series';
import { Empty, Kpi, Notice, PageHead, Segmented, Skeleton } from './ui';

type HeroView = 'networth' | 'returns' | 'excess' | 'drawdown';
type Bench = 'SPY' | 'QQQ';

export function StockOverviewPage() {
  const { prefs, navigate } = useAppShell();
  const zen = prefs.zen_mode;
  const accounts = useStockAccounts();
  const rev = useStockRevision();
  const { range, filter } = useStockRange();
  const limits = thresholdsOf(useStockPrefs().data);
  const classes = useAssetClasses();
  const record = useRecordAction();
  const scope = accounts.selected ? { account_id: accounts.selected } : {};
  const overview = useLoader(`ov:${accounts.selected}:${range.raw}:${rev}`, (signal) => api.getStockOverview({ ...scope, ...filter }, signal));
  const holdings = useLoader(`ov-h:${accounts.selected}:${rev}`, (signal) => api.getHoldings({ ...scope, status: 'OPEN' }, signal));
  const recent = useLoader(`ov-a:${accounts.selected}:${rev}`, (signal) => api.listStockActivities({ ...scope, limit: 6 }, signal));
  const data = overview.data;
  const stale = Boolean(overview.stale || holdings.stale || recent.stale);
  const exp = useMemo(() => exposures(holdings.data ?? [], classes), [holdings.data, classes]);
  const focus = (accountId: string, symbol: string, zone?: string) => navigate('stocks-holdings', { params: { focus: `${accountId}:${symbol}${zone ? `:${zone}` : ''}` }, preserveParams: true });

  return (
    <section className="pf-page pf-stocks" aria-labelledby="page-title">
      <PageHead title="股票总览" info="30 秒晨检：资产多少、今天靠什么涨跌、是否跑赢大盘、哪些仓位临近止损或目标。所有金额以 USD 计价。" />
      <StockCommandBar holdings={holdings.loading ? null : holdings.data} onRecord={record} />
      {overview.error && <Notice tone="error" title="总览加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={overview.reload}>重试</button>}>{overview.error}</Notice>}
      {!data && !overview.error && <div className="pf-kpis kpi-band pf-kpi-band-6">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} />)}</div>}
      {holdings.error && <Notice tone="error" title="持仓加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={holdings.reload}>重试</button>}>{holdings.error}</Notice>}
      <div className={`pf-data${stale ? ' pf-stale' : ''}`} aria-busy={stale} inert={stale}>
      {data && <>
        <KpiBand data={data} zen={zen} bench={limits.benchmark} />
        <StructureBars data={data} zen={zen} limits={limits} />
        <div className="pf-grid-main">
          <HeroCard data={data} zen={zen} defaultBench={limits.benchmark} rangeLabel={range.label} />
          <MapCard exposures={exp} data={data} zen={zen} onPick={(e) => focus(e.accountId, e.symbol)} />
        </div>
      </>}
      <div className="pf-grid-3">
        <MoversCard exposures={exp} zen={zen} overviewKey={overview.dataKey} overviewPending={overview.loading} netWorth={data?.net_worth ?? null} accountScope={accounts.selected} rangeFilter={filter} rangeKey={range.raw} rev={rev}
          onPick={(symbol) => { const e = exp.find((x) => x.symbol === symbol); if (e) focus(e.accountId, e.symbol); }} />
        {holdings.data && data ? <SignalsCard holdings={holdings.data} exposures={exp} overview={data} limits={limits} onPick={focus}
          onRecord={record} zen={zen} merged={!accounts.selected && accounts.accounts.length > 1}
          accountName={(id) => accounts.accounts.find((a) => a.id === id)?.name ?? id} /> : !holdings.error && !overview.error ? <Skeleton label="正在加载风险与信号…" /> : null}
        <RecentCard items={recent.data?.activities ?? null} error={recent.error} zen={zen} merged={!accounts.selected}
          accountName={(id) => accounts.accounts.find((a) => a.id === id)?.name ?? id}
          onPick={(id) => navigate('stocks-activities', { params: { focus: id }, preserveParams: true })}
          onAll={() => navigate('stocks-activities', { preserveParams: true })} />
      </div>
      </div>
    </section>
  );
}

function businessDays(from: string, to: string) {
  let n = 0;
  const d = new Date(`${from}T12:00:00Z`), end = new Date(`${to}T12:00:00Z`);
  while (d < end && n < 30) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() % 6 !== 0) n += 1; }
  return n;
}

function KpiBand({ data, zen, bench }: { data: StockOverview; zen: boolean; bench: Bench }) {
  const last = data.equity.at(-1);
  const benchRet = num(bench === 'SPY' ? last?.spy_return_pct : last?.qqq_return_pct);
  const otherRet = num(bench === 'SPY' ? last?.qqq_return_pct : last?.spy_return_pct);
  const twr = num(data.twr);
  const dayBase = data.net_worth && data.day_pnl ? num(sub(data.net_worth, data.day_pnl)) : null;
  const dayPct = dayBase && data.day_pnl ? ((num(data.day_pnl) ?? 0) / dayBase) * 100 : null;
  const multiDay = data.day_pnl_base_date && data.day_pnl_date ? businessDays(data.day_pnl_base_date, data.day_pnl_date) > 1 : false;
  const span = maxDrawdownSpan(data.equity.map((p) => ({ date: p.date, dd: num(p.drawdown_pct) })));
  const costPct = data.cost_basis && data.unrealized_pnl && sign(data.cost_basis) > 0 ? ((num(data.unrealized_pnl) ?? 0) / (num(data.cost_basis) ?? 1)) * 100 : null;
  return (
    <div className="pf-kpis kpi-band pf-kpi-band-6">
      <Kpi label="总资产净值" value={money(data.net_worth, zen)} sub={data.net_worth == null ? '存在缺价持仓，暂无法估值' : <>现金 {pct(data.cash_pct, 1)} · 市值 {compactMoney(data.market_value, zen)}</>} />
      <Kpi info="账户净值相对前一估值日的变动，含现金利息、费税；与仅按在仓股数计算的持仓今日变动不同。" label={<>净值日变动{multiDay && <span className="pf-badge pf-badge--warn">多日累计</span>}</>} value={signedMoney(data.day_pnl, zen)} valueClass={tone(data.day_pnl)}
        sub={<><span className={tone(data.day_pnl)}>{fpct(dayPct, 2, true)}</span> · vs {data.day_pnl_base_date ? data.day_pnl_base_date.slice(5) : '—'} 收盘</>} />
      <Kpi label="区间收益" value={signedMoney(data.total_pnl, zen)} valueClass={tone(data.total_pnl)} sub={<>TWR <b className={tone(data.twr)}>{pct(data.twr, 2, true)}</b> · 净入金 {compactMoney(data.net_deposits, zen, true)}</>} />
      <Kpi label="浮动盈亏" value={signedMoney(data.unrealized_pnl, zen)} valueClass={tone(data.unrealized_pnl)}
        sub={<>成本 {compactMoney(data.cost_basis, zen)} · <span className={tone(data.unrealized_pnl)}>{fpct(costPct, 1, true)}</span></>} />
      <Kpi label={`vs ${bench} 超额`} info="此处为算术百分点差：组合收益率 Rp − 基准收益率 Rb，单位 pp。主图「超额」采用几何超额 (1+Rp)/(1+Rb)−1，单位 %；两者衡量口径不同。" value={`算术 ${pp(twr != null && benchRet != null ? twr - benchRet : null)}`} valueClass={twr != null && benchRet != null ? (twr >= benchRet ? 'is-pos' : 'is-neg') : ''}
        sub={<>{bench === 'SPY' ? 'QQQ' : 'SPY'} {pp(twr != null && otherRet != null ? twr - otherRet : null)} · {bench} {fpct(benchRet, 1, true)}</>} />
      <Kpi label="最大回撤" value={data.max_drawdown_pct == null ? '—' : fpct(-(num(data.max_drawdown_pct) ?? 0), 2)} valueClass="is-neg"
        sub={span ? `${span.peak.slice(5)} → ${span.trough.slice(5)}${span.recovery ? ` · ${span.recovery.slice(5)} 收复` : ' · 未收复'}` : '区间内无回撤'} />
    </div>
  );
}

function StructureBars({ data, zen, limits }: { data: StockOverview; zen: boolean; limits: Thresholds }) {
  const cls = (key: string) => data.allocations.find((a) => a.dimension === 'ASSET_CLASS' && a.key === key);
  const segments = [
    { key: 'STOCK', label: '个股', item: cls('STOCK'), className: 'is-stock' },
    { key: 'ETF', label: 'ETF', item: cls('ETF'), className: 'is-etf' },
    { key: 'CASH', label: '现金', item: cls('CASH'), className: 'is-cash' },
  ].filter((s) => s.item && (num(s.item.weight_pct) ?? 0) > 0);
  const cash = num(data.cash_pct);
  const cashState = cash == null ? null : cash < limits.cashLow ? '偏低' : cash > limits.cashHigh ? '偏高' : '达标';
  const market = num(data.market_value), cost = num(data.cost_basis);
  const costShare = market && cost ? Math.min((cost / Math.max(market, cost)) * 100, 100) : 0;
  const gain = data.market_value && data.cost_basis ? sub(data.market_value, data.cost_basis) : null;
  const parts = [
    { label: '已实现', value: data.realized_pnl, className: 'is-realized' },
    { label: '未实现Δ', value: data.unrealized_change, className: 'is-unrealized' },
    { label: '股息利息', value: data.income, className: 'is-income' },
    { label: '费税', value: data.costs === '0' ? '0' : `-${data.costs.replace('-', '')}`, className: 'is-cost' },
  ];
  const mags = parts.map((p) => Math.abs(num(p.value) ?? 0));
  const magTotal = mags.reduce((a, b) => a + b, 0) || 1;
  return (
    <div className="pf-structure" role="group" aria-label="资产与收益结构">
      <div className="pf-structure-row">
        <span className="pf-structure-label">资产结构</span>
        <span className="pf-stackbar" role="img" aria-label={segments.map((s) => `${s.label} ${pct(s.item?.weight_pct ?? null, 1)}`).join('，')}>
          {segments.map((s) => <i key={s.key} className={s.className} style={{ flexGrow: Math.max(num(s.item?.weight_pct) ?? 0, 0.5) }}><span>{s.label} {pct(s.item?.weight_pct ?? null, 0)}</span></i>)}
        </span>
        <span className={`pf-structure-note${cashState === '达标' ? '' : ' is-warn'}`}>
          {cashState && cashState !== '达标' && <AlertTriangle size={12} aria-hidden="true" />}现金目标带 {limits.cashLow}–{limits.cashHigh}% · {cashState ?? '—'}
        </span>
      </div>
      <div className="pf-structure-row">
        <span className="pf-structure-label">成本→市值</span>
        <span className="pf-costbar" role="img" aria-label={`浮动收益率 ${fpct(market && cost ? ((market - cost) / cost) * 100 : null, 1, true)}`}>
          <i className="is-cost" style={{ inlineSize: `${costShare}%` }} />
          <i className={gain && sign(gain) < 0 ? 'is-loss' : 'is-gain'} style={{ inlineSize: `${100 - costShare}%` }} />
        </span>
        <span className="pf-structure-note">成本 {compactMoney(data.cost_basis, zen)} → 市值 {compactMoney(data.market_value, zen)}
          {' '}<b className={tone(gain)}>({fpct(market && cost ? ((market - cost) / cost) * 100 : null, 1, true)})</b></span>
      </div>
      <div className="pf-structure-row">
        <span className="pf-structure-label">区间拆分</span>
        <span className="pf-splitbar" role="img" aria-label={parts.map((p, i) => `${p.label} 占 ${(((mags[i] ?? 0) / magTotal) * 100).toFixed(0)}%`).join('，')}>
          {parts.map((p, i) => <i key={p.label} className={`${p.className}${sign(p.value ?? '0') < 0 ? ' is-negative' : ''}`} style={{ flexGrow: Math.max(mags[i] ?? 0, magTotal * 0.004) }} />)}
        </span>
        <span className="pf-structure-note pf-split-legend">
          {parts.map((p) => <span key={p.label}><i className={p.className} aria-hidden="true" />{p.label} <b className={tone(p.value)}>{compactMoney(p.value, zen, true)}</b></span>)}
        </span>
      </div>
    </div>
  );
}

const viewOptions = [
  { value: 'networth' as const, label: '净值 vs 本金' },
  { value: 'returns' as const, label: '收益率 vs 基准' },
  { value: 'excess' as const, label: '超额' },
  { value: 'drawdown' as const, label: '回撤' },
];

function HeroCard({ data, zen, defaultBench, rangeLabel }: { data: StockOverview; zen: boolean; defaultBench: Bench; rangeLabel: string }) {
  const p = usePalette(true);
  const [view, setView] = useState<HeroView>('networth');
  const [bench, setBench] = useState<Bench>(defaultBench);
  const [backfill, setBackfill] = useState<{ busy: boolean; text: string | null }>({ busy: false, text: null });
  const points = data.equity;
  const byDate = useMemo(() => new Map(points.map((pt) => [pt.date, pt])), [points]);
  const derived = useMemo(() => {
    const port = points.map((pt) => num(pt.portfolio_return_pct));
    const spy = points.map((pt) => num(pt.spy_return_pct));
    const qqq = points.map((pt) => num(pt.qqq_return_pct));
    return { port, spy, qqq, spyDD: drawdownFromReturns(spy), qqqDD: drawdownFromReturns(qqq) };
  }, [points]);
  const span = useMemo(() => maxDrawdownSpan(points.map((pt) => ({ date: pt.date, dd: num(pt.drawdown_pct) }))), [points]);

  const series = useMemo<TimeSeriesSpec[]>(() => {
    const at = (values: (number | null)[]) => points.map((pt, i) => ({ time: pt.date, value: values[i] ?? null }));
    const benchSeries = bench === 'SPY' ? derived.spy : derived.qqq;
    if (view === 'networth') {
      const markers: TimeMarker[] = [];
      for (let i = 1; i < points.length; i++) {
        const prev = points[i - 1]?.invested_capital, cur = points[i]?.invested_capital;
        if (!prev || !cur) continue;
        const delta = sub(cur, prev);
        if (sign(delta) === 0) continue;
        const inflow = sign(delta) > 0;
        markers.push({ time: points[i]?.date ?? '', position: inflow ? 'belowBar' : 'aboveBar', shape: inflow ? 'arrowUp' : 'arrowDown', color: inflow ? p.positive : p.negative, text: zen ? (inflow ? '入金' : '出金') : compactMoney(delta, false, true) });
      }
      return [
        { id: 'nw', kind: 'area', color: p.portfolio, data: points.map((pt) => ({ time: pt.date, value: num(pt.net_worth) })), format: 'money', lastValue: true },
        { id: 'inv', kind: 'line', color: p.quiet, data: points.map((pt) => ({ time: pt.date, value: num(pt.invested_capital) })), format: 'money', dashed: true, steps: true, width: 1, markers },
      ];
    }
    if (view === 'returns') {
      return [
        { id: 'port', kind: 'area', color: p.portfolio, data: at(derived.port), format: 'pct', lastValue: true },
        { id: 'spy', kind: 'line', color: p.quiet, data: at(derived.spy), format: 'pct', dashed: true, width: 1, lastValue: true },
        { id: 'qqq', kind: 'line', color: p.quiet, data: at(derived.qqq), format: 'pct', dashed: true, width: 1, lastValue: true },
      ];
    }
    if (view === 'excess') {
      return [{ id: 'ex', kind: 'baseline', color: p.positive, baseline: { pos: p.positive, neg: p.negative }, data: at(derived.port.map((r, i) => geometricExcess(r, benchSeries[i] ?? null))), format: 'pct', lastValue: true }];
    }
    const ddMarkers: TimeMarker[] = span ? [
      { time: span.peak, position: 'aboveBar', shape: 'circle', color: p.text, text: '峰' },
      { time: span.trough, position: 'belowBar', shape: 'arrowUp', color: p.negative, text: `谷 ${fpct(span.depth, 1)}` },
    ] : [];
    return [
      { id: 'dd', kind: 'area', color: p.negative, fill: [p.negative + '10', p.negative + '66'], invert: true, data: points.map((pt) => ({ time: pt.date, value: num(pt.drawdown_pct) })), format: 'pct', width: 1, markers: ddMarkers, lastValue: true },
      { id: 'bdd', kind: 'line', color: p.quiet, dashed: true, width: 1, data: at(bench === 'SPY' ? derived.spyDD : derived.qqqDD), format: 'pct' },
    ];
  }, [view, bench, points, derived, span, p, zen]);

  const legend = (time: string | null) => {
    const pt = (time ? byDate.get(time) : undefined) ?? points.at(-1);
    if (!pt) return null;
    const idx = points.indexOf(pt);
    const item = (label: string, value: string, cls = '', swatch?: string) => <span className="pf-tl-item" key={label}>
      <em>{swatch && <i style={{ background: swatch }} aria-hidden="true" />}{label}</em><b className={cls}>{value}</b></span>;
    const date = <span className="pf-tl-date" key="d">{pt.date}{time ? '' : ' · 最新'}
      {data.quote_as_of && data.quote_as_of < (points.at(-1)?.date ?? '') && <span> · 估值截至 {data.quote_as_of.slice(5)} 收盘</span>}</span>;
    if (view === 'networth') {
      const surplus = pt.net_worth && pt.invested_capital ? sub(pt.net_worth, pt.invested_capital) : null;
      const surplusPct = surplus && pt.invested_capital && sign(pt.invested_capital) > 0 ? ((num(surplus) ?? 0) / (num(pt.invested_capital) ?? 1)) * 100 : null;
      return [item('净值', money(pt.net_worth, zen), '', p.portfolio), item('投入本金', money(pt.invested_capital, zen), 'is-quiet', p.quiet),
        item('盈余', `${signedMoney(surplus, zen)} ${fpct(surplusPct, 1, true)}`, tone(surplus)), date];
    }
    if (view === 'returns') {
      return [item('组合', pct(pt.portfolio_return_pct, 2, true), tone(pt.portfolio_return_pct), p.portfolio), item('SPY', pct(pt.spy_return_pct, 2, true), '', p.quiet),
        item('QQQ', pct(pt.qqq_return_pct, 2, true), '', p.quiet), date];
    }
    if (view === 'excess') {
      const ex = geometricExcess(derived.port[idx] ?? null, (bench === 'SPY' ? derived.spy : derived.qqq)[idx] ?? null);
      return [item(`几何超额 vs ${bench}`, fpct(ex, 2, true), ex == null ? '' : ex >= 0 ? 'is-pos' : 'is-neg'), item('组合', pct(pt.portfolio_return_pct, 2, true)), date];
    }
    const bdd = (bench === 'SPY' ? derived.spyDD : derived.qqqDD)[idx] ?? null;
    return [item('组合回撤', pct(pt.drawdown_pct, 2), 'is-neg', p.negative), item(`${bench} 回撤`, fpct(bdd, 2), '', p.quiet),
      ...(span ? [item('最大回撤', `${fpct(span.depth, 2)} · ${span.peak.slice(5)}→${span.trough.slice(5)}`, 'is-neg')] : []), date];
  };

  async function runBackfill() {
    const first = points[0]?.date;
    if (!first) return;
    setBackfill({ busy: true, text: null });
    try {
      const items = await api.backfillQuotes({ symbols: ['SPY', 'QQQ'], date_from: first });
      const failed = items.filter((i) => i.error);
      setBackfill({ busy: false, text: failed.length ? `回填失败：${failed.map((f) => `${f.symbol} ${f.error?.message ?? ''}`).join('；')}` : `已回填 ${items.reduce((n, i) => n + i.inserted, 0)} 条基准收盘价` });
      bumpStockRevision();
    } catch (e) {
      setBackfill({ busy: false, text: errorText(e) });
    }
  }

  const last = points.at(-1);
  const label = view === 'networth' ? `组合净值与投入本金阶梯，区间 ${rangeLabel}，累计收益 ${pct(last?.portfolio_return_pct ?? null, 1, true)}`
    : view === 'returns' ? `累计收益率：组合 ${pct(last?.portfolio_return_pct ?? null, 1, true)}，SPY ${pct(last?.spy_return_pct ?? null, 1, true)}，QQQ ${pct(last?.qqq_return_pct ?? null, 1, true)}`
      : view === 'excess' ? `相对 ${bench} 的几何超额收益曲线` : `水下回撤对比，组合最大回撤 ${fpct(span?.depth ?? null, 1)}`;
  return (
    <article className="pf-card hero-scope pf-hero">
      <div className="pf-card-head">
        <div><h2>组合净值与基准 <InfoTip label="主图说明" content="悬停查看逐日数值，双击复位。实线面积 = 组合净值；阶梯虚线 = 投入本金（期初净值 + 累计净出入金），▲ 入金 ▼ 出金；两线之差即赚到的钱。超额视图：几何超额 = (1 + 组合) ÷ (1 + 基准) − 1，绿色在上表示跑赢。" /></h2><p>{rangeLabel}</p></div>
        <div className="pf-card-tools">
          <Segmented label="主图视角" value={view} onChange={setView} options={viewOptions} size="sm" />
          {(view === 'excess' || view === 'drawdown') && <Segmented label="对比基准" value={bench} onChange={setBench} size="sm" options={[{ value: 'SPY', label: 'SPY' }, { value: 'QQQ', label: 'QQQ' }]} />}
        </div>
      </div>
      {benchmarkMissing(points) && <Notice tone="warn" title="SPY/QQQ 缺少历史收盘价" action={<button type="button" className="pf-btn pf-btn--sm" disabled={backfill.busy} onClick={() => void runBackfill()}>{backfill.busy ? '回填中…' : '回填基准行情'}</button>}>基准曲线不完整。</Notice>}
      {backfill.text && <Notice tone="info">{backfill.text}</Notice>}
      {points.length < 2
        ? <Empty art title="净值曲线需要至少两个估值日">先在「交易数据」录入入金与买入流水。</Empty>
        : <StockTimeChart series={series} zen={zen} label={label} size="xl" legend={legend} />}
    </article>
  );
}

type MapMode = 'heat' | 'class';
type ColorMode = 'day' | 'pnl';

function MapCard({ exposures: items, data, zen, onPick }: { exposures: SymbolExposure[]; data: StockOverview; zen: boolean; onPick: (e: SymbolExposure) => void }) {
  const p = usePalette();
  const [mode, setMode] = useState<MapMode>('heat');
  const [color, setColor] = useState<ColorMode>('day');
  const groups = useMemo(() => {
    const cls = (key: string) => data.allocations.find((a) => a.dimension === 'ASSET_CLASS' && a.key === key);
    return [
      { key: 'ETF', label: 'ETF', weight: cls('ETF')?.weight_pct ?? null, items: items.filter((e) => e.assetClass === 'ETF') },
      { key: 'STOCK', label: '个股', weight: cls('STOCK')?.weight_pct ?? null, items: items.filter((e) => e.assetClass !== 'ETF') },
    ].filter((g) => g.items.length > 0);
  }, [items, data.allocations]);
  const cap = color === 'day' ? 3 : 30;
  const metric = (e: SymbolExposure) => (color === 'day' ? e.dayPct : e.unrealizedPct);
  const option = useMemo(() => ({
    tooltip: {
      ...tooltipBase(p),
      formatter: (params: { data?: { key?: string } }) => {
        const e = items.find((x) => x.symbol === params.data?.key);
        if (!e) return '';
        return `<strong>${escapeHTML(e.symbol)}</strong> · ${escapeHTML(e.name)}<br/>市值 ${escapeHTML(money(e.market, zen))} · 占净值 ${escapeHTML(fpct(e.weightPct, 1))}<br/>今日 ${escapeHTML(fpct(e.dayPct, 2, true))} · 浮盈 ${escapeHTML(fpct(e.unrealizedPct, 1, true))}`;
      },
    },
    series: [{
      type: 'treemap', roam: false, nodeClick: false, breadcrumb: { show: false }, squareRatio: 1.618,
      left: 0, right: 0, top: 0, bottom: 0, animationDurationUpdate: 280,
      levels: [
        { itemStyle: { borderWidth: 0, gapWidth: 6, borderColor: p.surface }, upperLabel: { show: false } },
        { itemStyle: { borderWidth: 0, gapWidth: 2, borderColor: p.surface, color: p.surface },
          upperLabel: { show: true, height: 20, color: p.muted, fontSize: 11, fontWeight: 600, formatter: (params: { name?: string }) => params.name ?? '' } },
        { itemStyle: { gapWidth: 2, borderRadius: 6, borderWidth: 0 }, upperLabel: { show: false } },
      ],
      label: { show: true, formatter: (params: { data?: { key?: string; tag?: string } }) => `{s|${params.data?.key ?? ''}}\n{v|${params.data?.tag ?? ''}}`,
        rich: { s: { fontFamily: p.mono, fontWeight: 650, fontSize: 13, lineHeight: 17 }, v: { fontFamily: p.mono, fontSize: 11, lineHeight: 15 } } },
      data: [
        ...groups.map((g) => ({
          name: `${g.label} ${pct(g.weight, 0)}`, key: g.key,
          children: g.items.map((e) => {
            const m = metric(e);
            const fill = divergingColor(m, cap, p);
            return { name: e.symbol, key: e.symbol, tag: fpct(m, 1, true), value: Math.max(num(e.market) ?? 0, 0), itemStyle: { color: fill }, label: { color: labelOn(fill, p) } };
          }),
        })),
      ],
    }],
  }), [groups, items, p, zen, cap, color]);
  const onEvents = useMemo(() => ({ click: (params: { data?: unknown }) => {
    const key = (params.data as { key?: string } | undefined)?.key;
    const e = items.find((x) => x.symbol === key);
    if (e) onPick(e);
  } }), [items, onPick]);
  const label = `持仓地图：${items.slice(0, 8).map((e) => `${e.symbol} 占 ${fpct(e.weightPct, 1)}，${color === 'day' ? '今日' : '浮盈'} ${fpct(metric(e), 1, true)}`).join('；')}`;
  return (
    <article className="pf-card pf-map-card">
      <div className="pf-card-head">
        <div><h2>持仓地图 <InfoTip label="持仓地图说明" content={<>面积 = 市值（现金 {pct(data.cash_pct, 1)} 未计入）；颜色 = {color === 'day' ? '今日涨跌 ±3%' : '浮盈 ±30%'}；点击直达档案。</>} /></h2></div>
        <div className="pf-card-tools">
          <Segmented label="地图视图" value={mode} onChange={setMode} size="sm" options={[{ value: 'heat', label: '热力' }, { value: 'class', label: '类别' }]} />
          {mode === 'heat' && <Segmented label="着色指标" value={color} onChange={setColor} size="sm" options={[{ value: 'day', label: '今日' }, { value: 'pnl', label: '浮盈%' }]} />}
        </div>
      </div>
      {items.length === 0 ? <Empty title="暂无持仓">录入买入流水后这里会出现持仓地图。</Empty>
        : mode === 'heat' ? <EChart option={option} label={label} size="fill" onEvents={onEvents} />
          : <ClassBars allocations={data.allocations} items={items} zen={zen} onPick={onPick} />}
      {mode === 'heat' && items.length > 0 && <div className="pf-scale" aria-hidden="true">
        <span>{color === 'day' ? '−3%' : '−30%'}</span><i style={{ background: `linear-gradient(90deg, ${p.diverge.neg}, ${p.diverge.mid}, ${p.diverge.pos})` }} /><span>{color === 'day' ? '+3%' : '+30%'}</span>
      </div>}
    </article>
  );
}

function ClassBars({ allocations, items, zen, onPick }: { allocations: StockAllocation[]; items: SymbolExposure[]; zen: boolean; onPick: (e: SymbolExposure) => void }) {
  const classes = allocations.filter((a) => a.dimension === 'ASSET_CLASS').sort((a, b) => (num(b.weight_pct) ?? 0) - (num(a.weight_pct) ?? 0));
  const label: Record<string, string> = { CASH: '现金', STOCK: '个股', ETF: 'ETF', FUTURES: '期货' };
  return (
    <div className="pf-alloc">
      {classes.map((c) => (
        <div key={c.key} className="pf-alloc-group">
          <div className="pf-alloc-row is-head">
            <span><strong>{label[c.key] ?? c.label}</strong></span>
            <span className="num">{pct(c.weight_pct, 1)} <span className="pf-muted">{compactMoney(c.market_value, zen)}</span></span>
            <span className="bar" aria-hidden="true"><i className={`is-${c.key.toLowerCase()}`} style={{ inlineSize: `${Math.min(Math.max(num(c.weight_pct) ?? 0, 0), 100)}%` }} /></span>
          </div>
          {items.filter((e) => (c.key === 'ETF' ? e.assetClass === 'ETF' : c.key === 'STOCK' ? e.assetClass !== 'ETF' : false)).map((e) => (
            <button type="button" key={e.symbol} className="pf-alloc-row is-item" onClick={() => onPick(e)}>
              <span><strong>{e.symbol}</strong> <span className="pf-muted">{e.name}</span></span>
              <span className="num">{fpct(e.weightPct, 1)}</span>
              <span className="bar" aria-hidden="true"><i style={{ inlineSize: `${Math.min(Math.max(e.weightPct ?? 0, 0), 100)}%` }} /></span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function MoversCard({ exposures: items, zen, overviewKey, overviewPending, netWorth, accountScope, rangeFilter, rangeKey, rev, onPick }: {
  overviewKey: string | null; overviewPending: boolean; exposures: SymbolExposure[]; zen: boolean; netWorth: string | null; accountScope: string; rangeFilter: { date_from?: string; date_to?: string }; rangeKey: string; rev: number; onPick: (symbol: string) => void;
}) {
  const p = usePalette();
  const [mode, setMode] = useState<'day' | 'range'>('day');
  const targetKey = `${accountScope}:${rangeKey}:${rev}`;
  const perf = useLoader(mode === 'range' ? `ov-perf:${targetKey}` : 'ov-perf:off', (signal) => mode === 'range'
    ? api.getStockPerformance({ ...(accountScope ? { account_id: accountScope } : {}), ...rangeFilter }, signal) : Promise.resolve(null));
  const aligned = !overviewPending && overviewKey === `ov:${targetKey}` && !perf.loading && perf.dataKey === `ov-perf:${targetKey}`;
  const rows = useMemo(() => {
    const list = mode === 'day'
      ? items.map((e) => ({ symbol: e.symbol, value: e.dayPnl, pctOf: e.dayPct }))
      : (aligned ? perf.data?.contributions ?? [] : []).map((c) => {
        const total = add(add(c.realized_pnl, c.unrealized_pnl ?? '0'), c.net_dividends);
        return { symbol: c.symbol, value: total, pctOf: netWorth ? ((num(total) ?? 0) / (num(netWorth) ?? 1)) * 100 : null };
      });
    const valued = list.filter((r): r is { symbol: string; value: string; pctOf: number | null } => r.value != null && sign(r.value) !== 0);
    const pos = valued.filter((r) => sign(r.value) > 0).sort((a, b) => (num(b.value) ?? 0) - (num(a.value) ?? 0)).slice(0, 5);
    const neg = valued.filter((r) => sign(r.value) < 0).sort((a, b) => (num(a.value) ?? 0) - (num(b.value) ?? 0)).slice(0, 5).reverse();
    return [...pos, ...neg];
  }, [mode, items, perf.data, netWorth, aligned]);
  const option = useMemo(() => {
    const max = Math.max(...rows.map((r) => Math.abs(num(r.value) ?? 0)), 1) * 1.35;
    const axis = axisBase(p);
    return {
      grid: { left: 4, right: 4, top: 4, bottom: 4, containLabel: true },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, ...tooltipBase(p), formatter: (params: { dataIndex: number }[]) => {
        const r = rows[params[0]?.dataIndex ?? -1];
        return r ? `<strong>${escapeHTML(r.symbol)}</strong><br/>${escapeHTML(signedMoney(r.value, zen))}${r.pctOf != null ? ` · ${escapeHTML(fpct(r.pctOf, 2, true))}` : ''}` : '';
      } },
      xAxis: { type: 'value', min: -max, max, ...axis, axisLabel: { show: false }, splitLine: { show: false } },
      yAxis: { type: 'category', inverse: true, data: rows.map((r) => r.symbol), ...axis, axisLine: { show: false }, axisLabel: { color: p.text, fontFamily: p.mono, fontWeight: 600, fontSize: 11 } },
      series: [{
        type: 'bar', barWidth: '58%',
        data: rows.map((r) => {
          const v = num(r.value) ?? 0;
          const text = zen ? fpct(r.pctOf, mode === 'day' ? 1 : 2, true) : compactMoney(r.value, false, true);
          return { value: v, itemStyle: { color: v >= 0 ? p.positive : p.negative, borderRadius: v >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] },
            label: { show: true, position: v >= 0 ? 'right' : 'left', formatter: text, color: p.muted, fontFamily: p.mono, fontSize: 11 } };
        }),
        markLine: { silent: true, symbol: 'none', data: [{ xAxis: 0 }], lineStyle: { color: p.border, type: 'solid' }, label: { show: false } },
      }],
    };
  }, [rows, p, zen, mode]);
  const onEvents = useMemo(() => ({ click: (params: { name?: string }) => { if (params.name) onPick(params.name); } }), [onPick]);
  return (
    <article className={`pf-card${mode === 'range' && perf.stale ? ' pf-stale' : ''}`} aria-busy={mode === 'range' && perf.loading} inert={mode === 'range' && perf.stale}>
      <div className="pf-card-head">
        <div><h2>涨跌贡献榜 <InfoTip label="贡献口径说明" content="今日视图显示今日盈亏 Top / Bottom 5；区间总贡献 = 已实现 + 未实现 + 股息。点击标的直达持仓档案。" /></h2><p>{mode === 'day' ? '今日 · Top / Bottom 5' : '区间 · 总贡献'}</p></div>
        <Segmented label="贡献口径" value={mode} onChange={setMode} size="sm" options={[{ value: 'day', label: '今日' }, { value: 'range', label: '区间' }]} />
      </div>
      {perf.error && mode === 'range' ? <Notice tone="error" action={<button type="button" className="pf-btn pf-btn--sm" onClick={perf.reload}>重试</button>}>{perf.error}</Notice>
        : mode === 'range' && (perf.loading || overviewPending) ? <Skeleton />
          : mode === 'range' && !aligned ? <Empty title="暂无可用的区间估值" />
          : rows.length === 0 ? <Empty title={mode === 'day' ? '今日暂无涨跌数据' : '区间内暂无贡献'}>需要至少两个交易日的收盘价。</Empty>
            : <EChart option={option} size="sm" onEvents={onEvents} label={`涨跌贡献：${rows.map((r) => `${r.symbol} ${fpct(r.pctOf, 1, true)}`).join('，')}`} />}
    </article>
  );
}

interface Signal { id: string; kind: 'stop' | 'target' | 'concentration' | 'stale' | 'plan' | 'move' | 'cash'; symbol: string; accountId: string; text: ReactNode; holding: HoldingPosition | null; zone?: string }

function SignalsCard({ holdings, exposures: items, overview, limits, onPick, onRecord, zen, merged, accountName }: {
  holdings: HoldingPosition[]; exposures: SymbolExposure[]; overview: StockOverview | null; limits: Thresholds; onPick: (accountId: string, symbol: string, zone?: string) => void;
  onRecord: (type?: StockActivityType) => void; zen: boolean; merged: boolean; accountName: (id: string) => string;
}) {
  const signals = useMemo(() => {
    const out: Signal[] = [];
    const open = holdings.filter((h) => h.status === 'OPEN');
    const cash = num(overview?.cash_pct);
    if (cash != null && cash < limits.cashLow) out.push({ id: 'cash', kind: 'cash', symbol: '现金', accountId: '', holding: null,
      text: <><b className="is-warn">{fpct(cash, 1)}</b> &lt; {limits.cashLow}%</> });
    for (const h of open) {
      const change = num(h.day_change_pct);
      if (change != null && Math.abs(change) >= 5) out.push({ id: `m:${holdingKey(h)}`, kind: 'move', symbol: h.symbol, accountId: h.account_id, holding: h,
        text: <>单日异动 <b className={change >= 0 ? 'is-pos' : 'is-neg'}>{fpct(change, 1, true)}</b></> });
    }
    for (const h of open) {
      const d = num(h.stop_distance_pct);
      if (d != null && d <= limits.stopAlert) out.push({ id: `s:${holdingKey(h)}`, kind: 'stop', symbol: h.symbol, accountId: h.account_id, holding: h, zone: 'plan', text: <>距止损 <b className="is-neg">{fpct(d, 1)}</b></> });
    }
    for (const h of open) {
      const d = num(h.target_distance_pct);
      if (d != null && d <= limits.targetAlert) out.push({ id: `t:${holdingKey(h)}`, kind: 'target', symbol: h.symbol, accountId: h.account_id, holding: h, zone: 'plan', text: <>距目标 <b className="is-pos">{fpct(d, 1)}</b></> });
    }
    for (const e of items) {
      const limit = e.assetClass === 'ETF' ? limits.etfConcentration : limits.concentration;
      if (limit != null && e.weightPct != null && e.weightPct > limit) {
        out.push({ id: `c:${e.symbol}`, kind: 'concentration', symbol: e.symbol, accountId: e.accountId, holding: open.find((h) => h.symbol === e.symbol && h.account_id === e.accountId) ?? null,
          text: <>{e.assetClass === 'ETF' ? 'ETF' : '个股'}集中度 <b className="is-warn">{fpct(e.weightPct, 1)}</b> &gt; {limit}%</> });
      }
    }
    for (const symbol of [...(overview?.stale_quote_symbols ?? []), ...(overview?.missing_quote_symbols ?? [])]) {
      const h = open.find((x) => x.symbol === symbol);
      out.push({ id: `q:${symbol}`, kind: 'stale', symbol, accountId: h?.account_id ?? '', holding: h ?? null, text: <>行情{overview?.missing_quote_symbols.includes(symbol) ? '缺失' : '过期'} · {h?.quote?.quote_date ?? '无收盘价'}</> });
    }
    const seen = new Set<string>();
    for (const h of open) {
      if (seen.has(holdingKey(h))) continue;
      seen.add(holdingKey(h));
      if (!h.plan || (h.plan.stop_price == null && h.plan.target_price == null)) out.push({ id: `p:${holdingKey(h)}`, kind: 'plan', symbol: h.symbol, accountId: h.account_id, holding: h, zone: 'plan', text: <>未设止损 / 目标</> });
    }
    return out;
  }, [holdings, items, overview, limits]);
  const alerts = signals.filter((s) => s.kind !== 'plan');
  const plans = signals.filter((s) => s.kind === 'plan');
  const icon = { stop: Crosshair, target: Target, concentration: AlertTriangle, stale: TimerOff, plan: CircleDashed, move: AlertTriangle, cash: AlertTriangle };
  const signalRow = (s: Signal) => {
    const Icon = icon[s.kind];
    return <li key={s.id}>
      {s.kind === 'cash' ? <div className="pf-signal is-cash">
        <Icon size={16} aria-hidden="true" />
        <span className="pf-signal-text"><strong>现金</strong> {s.text}</span>
        <button type="button" className="pf-btn pf-btn--sm" disabled={zen} title={zen ? '关闭隐私模式后可记入金' : undefined} onClick={() => onRecord('DEPOSIT')}>记入金</button>
      </div> : <button type="button" className={`pf-signal is-${s.kind}`} onClick={() => s.accountId && onPick(s.accountId, s.symbol, s.zone)}>
        <Icon size={16} aria-hidden="true" />
        <span className="pf-signal-text"><strong>{s.symbol}</strong>{merged && s.accountId && <span className="pf-acct-tag">{s.kind === 'concentration' ? '合并' : accountName(s.accountId)}</span>} {s.text}</span>
        {s.holding && (s.kind === 'stop' || s.kind === 'target') && <StockPriceRuler compact symbol={s.symbol} alertPct={limits.stopAlert}
          input={{ stop: s.holding.plan?.stop_price ?? null, avg: s.holding.avg_cost, price: s.holding.latest_price, target: s.holding.plan?.target_price ?? null }} />}
      </button>}
    </li>;
  };
  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2>风险与信号 <InfoTip label="风险阈值说明" content={<>止损 ≤{limits.stopAlert}%；目标 ≤{limits.targetAlert}%；个股集中度 &gt;{limits.concentration ?? '—'}%，ETF &gt;{limits.etfConcentration ?? '—'}%；单日涨跌绝对值 ≥5%；现金占比 &lt;{limits.cashLow}%；行情过期或缺失。未设止损 / 目标按账户与标的独立核查，作为平静提示单独列示，不计入预警数。</>} /></h2></div>
        <span className={`pf-badge${alerts.length ? ' pf-badge--warn' : ''}`}>{alerts.length} 条预警</span>
      </div>
      {alerts.length > 0 ? <ul className="pf-signals">{alerts.slice(0, 8).map(signalRow)}</ul>
        : <Empty title={holdings.length ? '暂无触发预警' : '暂无持仓'}>{holdings.length ? '当前已观测数据未触发风险阈值。' : '录入持仓后检查价格、计划与集中度。'}</Empty>}
      {alerts.length > 8 && <details className="pf-signal-more"><summary>其余预警 {alerts.length - 8}</summary><ul className="pf-signals">{alerts.slice(8).map(signalRow)}</ul></details>}
      {plans.length > 0 && <details className="pf-signal-more"><summary>计划提示 {plans.length}</summary><ul className="pf-signals">{plans.map(signalRow)}</ul></details>}
    </article>
  );
}

function RecentCard({ items, error, zen, merged, accountName, onPick, onAll }: {
  items: StockActivity[] | null; error: string | null; zen: boolean; merged: boolean; accountName: (id: string) => string; onPick: (id: string) => void; onAll: () => void;
}) {
  return (
    <article className="pf-card">
      <div className="pf-card-head"><div><h2>最近动态 <InfoTip label="最近动态说明" content="最新 6 条流水；点击定位至交易数据中的对应记录。" /></h2></div><Flag size={15} className="pf-muted" aria-hidden="true" /></div>
      {error && <Notice tone="error">{error}</Notice>}
      {!items && !error && <Skeleton />}
      {items && items.length === 0 && <Empty title="还没有流水">从「入金」开始记录。</Empty>}
      {items && items.length > 0 && <ul className="pf-recent">
        {items.map((a) => (
          <li key={a.id}>
            <button type="button" onClick={() => onPick(a.id)}>
              <time dateTime={a.occurred_at}>{dayET(a.occurred_at).slice(5)}</time>
              <span className="pf-typetag" data-kind={a.activity_type}><i aria-hidden="true" />{activityLabels[a.activity_type]}</span>
              <span className="pf-recent-desc">{a.symbol ?? (merged ? accountName(a.account_id) : '现金')}{a.qty && a.activity_type !== 'SPLIT' ? ` ${quantity(a.qty)} 股` : a.activity_type === 'SPLIT' ? ` ×${a.split_ratio ?? ''}` : ''}</span>
              <span className={`num ${tone(a.net_amount)}`}>{a.activity_type === 'SPLIT' ? '—' : signedMoney(a.net_amount, zen)}</span>
            </button>
          </li>
        ))}
      </ul>}
      <button type="button" className="pf-link-btn" onClick={onAll}>查看全部流水<ArrowRight size={13} aria-hidden="true" /></button>
    </article>
  );
}
