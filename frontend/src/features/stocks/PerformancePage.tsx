import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { api } from '../../contracts/api';
import type { HoldingPosition, StockActivity, StockAttribution, StockContribution, StockEquityPoint, StockFilter, StockMonthlyDividend, StockMonthlyReturn, StockPerformance, StockRiskMetrics } from '../../contracts/types';
import { EChart, alphaHex, axisBase, divergingColor, escapeHTML, labelOn, tooltipBase, usePalette } from './charts';
import { StockCommandBar, useRecordAction } from './StockCommandBar';
import { StockTimeChart } from './StockTimeChart';
import type { TimeSeriesSpec } from './StockTimeChart';
import { add, neg, sign, sub, sum } from './lib/decimal';
import { compactMoney, fpct, money, pct, pp, signedMoney, tone } from './lib/format';
import { thresholdsOf, useLoader, useStockAccounts, useStockPrefs, useStockRevision } from './lib/hooks';
import { monthEnd, useStockRange } from './lib/range';
import { daysBetween, drawdownFromReturns, geometricExcess, num } from './lib/series';
import { Empty, Kpi, Notice, PageHead, Segmented, Skeleton, TableRegion } from './ui';

type Bench = 'SPY' | 'QQQ';

export function StockPerformancePage() {
  const { prefs, navigate } = useAppShell();
  const zen = prefs.zen_mode;
  const accounts = useStockAccounts();
  const rev = useStockRevision();
  const { range, setRange, filter } = useStockRange();
  const stockPrefs = useStockPrefs();
  const limits = thresholdsOf(stockPrefs.data);
  const record = useRecordAction();
  const scope = accounts.selected ? { account_id: accounts.selected } : {};
  const [bench, setBench] = useState<Bench | null>(null);
  // Until the stored preference arrives the default benchmark is unknown; wait instead of guessing.
  const benchmark = bench ?? limits.benchmark;
  const perf = useBenchPerformance({ ...scope, ...filter }, `${accounts.selected}:${range.raw}:${rev}`, benchmark, bench !== null || stockPrefs.loaded);
  const full = useLoader(range.preset === 'ALL' ? 'perf-all:same' : `perf-all:${accounts.selected}:${rev}`, (signal) => range.preset === 'ALL' ? Promise.resolve(null) : api.getStockPerformance(scope, signal));
  const closed = useLoader(`perf-closed:${accounts.selected}:${rev}`, (signal) => api.getHoldings({ ...scope, status: 'CLOSED' }, signal));
  const open = useLoader(`perf-open:${accounts.selected}:${rev}`, (signal) => api.getHoldings({ ...scope, status: 'OPEN' }, signal));
  const data = perf.data;
  const matrixSource = range.preset === 'ALL' ? data : full.data;
  const accountOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of [...(closed.data ?? []), ...(open.data ?? [])]) map.set(h.symbol, h.account_id);
    return map;
  }, [closed.data, open.data]);
  const focus = (symbol: string) => { const acc = accountOf.get(symbol); if (acc) navigate('stocks-holdings', { params: { focus: `${acc}:${symbol}` }, preserveParams: true }); };

  return (
    <section className="pf-page pf-stocks" aria-labelledby="page-title">
      <PageHead title="收益分析" description="机构级 Tear-Sheet：TWR 衡量选股能力、IRR 反映资金时点；月度矩阵、收益 / 资金双桥与风险指标告诉你钱从哪里来、是在冒险还是能力强。" />
      <StockCommandBar holdings={open.data} onRecord={record} />
      {perf.error && <Notice tone="error" title="收益分析加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={perf.reload}>重试</button>}>{perf.error}</Notice>}
      {!data && !perf.error && <div className="pf-kpis kpi-band pf-kpi-band-6">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} />)}</div>}
      {data && <>
        <KpiBand data={data} closed={closed.data} bench={benchmark} />
        <TearSheetHero data={data} zen={zen} bench={benchmark} onBench={setBench} rangeLabel={range.label} />
        <article className="pf-card">
          <div className="pf-card-head">
            <div><h2>月度收益矩阵</h2><p>年份 × 月份 · 每年下方小字为 {benchmark} 月收益 · 悬停看 $ 盈亏与超额 · 点击某月把区间设为该月</p></div>
            {range.preset === null && <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => setRange(null)}>恢复全部区间</button>}
          </div>
          {matrixSource ? <MonthlyMatrix perf={matrixSource} zen={zen} bench={benchmark} activeMonth={range.preset === null ? range.label : null}
            onPick={(month) => setRange(`${month}-01~${monthEnd(month)}`)} /> : <Skeleton />}
        </article>
        <div className="pf-grid-2">
          <Bridges a={data.attribution} zen={zen} />
          <ContributionCard items={data.contributions} closedSymbols={new Set((closed.data ?? []).map((h) => h.symbol))} zen={zen} onPick={focus} />
        </div>
        <div className="pf-grid-2">
          <IncomeCard months={data.monthly_dividends} equity={data.equity} zen={zen} accountScope={accounts.selected} filter={filter} rangeKey={range.raw} rev={rev} />
          <RiskTable risk={data.risk} riskFree={data.risk_free_pct} bench={benchmark} pending={perf.riskPending} />
        </div>
      </>}
    </section>
  );
}

function annualize(totalPct: number | null, days: number): number | null {
  if (totalPct == null || days < 60) return null;
  return ((1 + totalPct / 100) ** (365 / days) - 1) * 100;
}

function KpiBand({ data, closed, bench }: { data: StockPerformance; closed: HoldingPosition[] | null; bench: Bench }) {
  const first = data.equity[0]?.date, last = data.equity.at(-1)?.date;
  const days = first && last ? daysBetween(first, last) : 0;
  const twr = num(data.twr), irr = num(data.irr);
  const port = data.risk.find((r) => r.series === 'PORTFOLIO');
  const benchRisk = data.risk.find((r) => r.series === bench);
  const twrYear = annualize(twr, days);
  const irrRange = irr != null ? ((1 + irr / 100) ** (days / 365) - 1) * 100 : null;
  const recovery = port?.drawdown_trough && port.drawdown_recovery ? daysBetween(port.drawdown_trough, port.drawdown_recovery) : null;
  const wins = (closed ?? []).filter((h) => sign(h.realized_pnl) > 0).length;
  const short = days < 60;
  return (
    <div className="pf-kpis kpi-band pf-kpi-band-6">
      <Kpi label="TWR · 区间" value={pct(data.twr, 2, true)} valueClass={tone(data.twr)} sub={<>年化 {short ? <span title="观察期不足 60 天，年化无意义">—</span> : fpct(twrYear, 1, true)} · {days} 天</>} />
      <Kpi label="IRR · 年化" value={short ? '—' : pct(data.irr, 2, true)} valueClass={tone(data.irr)} title={short ? '观察期不足 60 天，年化无意义' : undefined}
        sub={<>区间≈ {fpct(irrRange, 2, true)} · 计入资金时点</>} />
      <Kpi label="最大回撤" value={data.max_drawdown_pct == null ? '—' : fpct(-(num(data.max_drawdown_pct) ?? 0), 2)} valueClass="is-neg"
        sub={port?.drawdown_peak ? `${port.drawdown_peak.slice(5)}→${port.drawdown_trough?.slice(5) ?? '—'}${recovery != null ? ` · 恢复 ${recovery}d` : ' · 未恢复'}` : '区间内无回撤'} />
      <Kpi label="年化波动率" value={fpct(num(port?.volatility_pct ?? null), 1)} sub={`${bench} ${fpct(num(benchRisk?.volatility_pct ?? null), 1)}`} />
      <Kpi label="Sharpe" value={num(port?.sharpe ?? null)?.toFixed(2) ?? '—'} valueClass={(num(port?.sharpe ?? null) ?? 0) >= 1 ? 'is-pos' : ''}
        sub={`Sortino ${num(port?.sortino ?? null)?.toFixed(2) ?? '—'} · ${bench} ${num(benchRisk?.sharpe ?? null)?.toFixed(2) ?? '—'}`} />
      <Kpi label="月度胜率" value={port ? `${port.positive_months}/${port.total_months}` : '—'}
        sub={closed ? `清仓胜率 ${wins}/${closed.length}` : '清仓胜率 —'} />
    </div>
  );
}

function TearSheetHero({ data, zen, bench, onBench, rangeLabel }: { data: StockPerformance; zen: boolean; bench: Bench; onBench: (b: Bench) => void; rangeLabel: string }) {
  const p = usePalette(true);
  const points = data.equity;
  const byDate = useMemo(() => new Map(points.map((pt, i) => [pt.date, i])), [points]);
  const derived = useMemo(() => {
    const port = points.map((pt) => num(pt.portfolio_return_pct));
    const spy = points.map((pt) => num(pt.spy_return_pct));
    const qqq = points.map((pt) => num(pt.qqq_return_pct));
    const b = bench === 'SPY' ? spy : qqq;
    return { port, spy, qqq, excess: port.map((r, i) => geometricExcess(r, b[i] ?? null)), benchDD: drawdownFromReturns(b), dd: points.map((pt) => num(pt.drawdown_pct)) };
  }, [points, bench]);
  const series = useMemo<TimeSeriesSpec[]>(() => {
    const at = (values: (number | null)[]) => points.map((pt, i) => ({ time: pt.date, value: values[i] ?? null }));
    const bc = bench === 'SPY' ? p.spy : p.qqq;
    return [
      { id: 'port', kind: 'area', pane: 0, color: p.portfolio, data: at(derived.port), format: 'pct', lastValue: true },
      { id: 'spy', kind: 'line', pane: 0, color: p.spy, data: at(derived.spy), format: 'pct', dashed: true, width: 1, lastValue: true },
      { id: 'qqq', kind: 'line', pane: 0, color: p.qqq, data: at(derived.qqq), format: 'pct', dashed: true, width: 1, lastValue: true },
      { id: 'ex', kind: 'baseline', pane: 1, color: p.positive, baseline: { pos: p.positive, neg: p.negative }, data: at(derived.excess), format: 'pct', width: 1, lastValue: true },
      { id: 'dd', kind: 'area', pane: 2, color: p.negative, fill: [alphaHex(p.negative, 0.06), alphaHex(p.negative, 0.42)], invert: true, data: at(derived.dd), format: 'pct', width: 1 },
      { id: 'bdd', kind: 'line', pane: 2, color: bc, data: at(derived.benchDD), format: 'pct', dashed: true, width: 1 },
    ];
  }, [points, derived, p, bench]);
  const stretch = useMemo(() => [0.6, 0.2, 0.2], []);
  const legend = (time: string | null) => {
    const i = time ? byDate.get(time) ?? points.length - 1 : points.length - 1;
    const pt = points[i];
    if (!pt) return null;
    const item = (label: string, value: string, cls = '', swatch?: string) => <span className="pf-tl-item" key={label}>
      <em>{swatch && <i style={{ background: swatch }} aria-hidden="true" />}{label}</em><b className={cls}>{value}</b></span>;
    const ex = derived.excess[i] ?? null;
    return [
      item('组合', pct(pt.portfolio_return_pct, 2, true), tone(pt.portfolio_return_pct), p.portfolio),
      item('SPY', pct(pt.spy_return_pct, 2, true), '', p.spy),
      item('QQQ', pct(pt.qqq_return_pct, 2, true), '', p.qqq),
      item(`超额 vs ${bench}`, fpct(ex, 2, true), ex == null ? '' : ex >= 0 ? 'is-pos' : 'is-neg'),
      item('回撤', pct(pt.drawdown_pct, 2), 'is-neg', p.negative),
      <span className="pf-tl-date" key="d">{pt.date}{time ? '' : ' · 最新'}</span>,
    ];
  };
  const last = points.at(-1);
  return (
    <article className="pf-card hero-scope pf-hero pf-hero--tear">
      <div className="pf-card-head">
        <div><h2>净值与超额 · 三窗格</h2><p>{rangeLabel} · 上：累计收益 · 中：几何超额（绿上红下）· 下：水下回撤 · 共享时间轴</p></div>
        <Segmented label="主基准" value={bench} onChange={onBench} size="sm" options={[{ value: 'SPY', label: 'SPY' }, { value: 'QQQ', label: 'QQQ' }]} />
      </div>
      {points.length < 2 ? <Empty art title="区间内估值日不足两天" /> : <StockTimeChart series={series} stretch={stretch} zen={zen} size="xl" legend={legend}
        label={`组合累计收益 ${pct(last?.portfolio_return_pct ?? null, 1, true)}，相对 ${bench} 超额 ${pp(derived.excess.at(-1) ?? null)}，最大回撤 ${fpct(-(num(data.max_drawdown_pct) ?? 0), 1)}`} />}
    </article>
  );
}

function MonthlyMatrix({ perf, zen, bench, activeMonth, onPick }: { perf: StockPerformance; zen: boolean; bench: Bench; activeMonth: string | null; onPick: (month: string) => void }) {
  const p = usePalette();
  const years = useMemo(() => {
    const byYear = new Map<string, Map<number, StockMonthlyReturn>>();
    for (const m of perf.monthly_returns) {
      const [year = '', month = '1'] = m.month.split('-');
      if (!byYear.has(year)) byYear.set(year, new Map());
      byYear.get(year)?.set(Number(month), m);
    }
    // Year-to-date from the backend's chained cumulative series (no client-side compounding).
    const equity = perf.equity;
    const ytd = (year: string, pick: (pt: StockEquityPoint) => string | null) => {
      const inYear = equity.filter((pt) => pt.date.startsWith(year));
      const before = equity.filter((pt) => pt.date < `${year}-01-01`).at(-1);
      const end = [...inYear].reverse().find((pt) => pick(pt) != null);
      if (!end) return null;
      const startValue = before ? num(pick(before)) : 0;
      const endValue = num(pick(end));
      if (startValue == null || endValue == null) return null;
      return ((1 + endValue / 100) / (1 + startValue / 100) - 1) * 100;
    };
    return [...byYear.entries()].sort(([x], [y]) => y.localeCompare(x)).map(([year, months]) => ({
      year, months,
      ytd: ytd(year, (pt) => pt.portfolio_return_pct),
      ytdBench: ytd(year, (pt) => (bench === 'SPY' ? pt.spy_return_pct : pt.qqq_return_pct)),
    }));
  }, [perf, bench]);
  if (years.length === 0) return <Empty title="暂无月度收益" />;
  const cell = (value: number | null, cap = 8) => {
    if (value == null) return undefined;
    const bg = divergingColor(value, cap, p);
    return { background: bg, color: labelOn(bg, p) };
  };
  return (
    <div className="pf-matrix-wrap" role="region" aria-label="月度收益矩阵" tabIndex={0}>
      <table className="pf-matrix">
        <thead><tr>
          <th scope="col">年份</th>
          {Array.from({ length: 12 }, (_, i) => <th key={i} scope="col">{i + 1}月</th>)}
          <th scope="col">YTD</th>
        </tr></thead>
        <tbody>
          {years.map(({ year, months, ytd, ytdBench }) => (
            <tr key={year}>
              <th scope="row">{year}</th>
              {Array.from({ length: 12 }, (_, i) => {
                const m = months.get(i + 1);
                const v = num(m?.return_pct ?? null);
                const b = num(bench === 'SPY' ? m?.spy_return_pct ?? null : m?.qqq_return_pct ?? null);
                const month = `${year}-${String(i + 1).padStart(2, '0')}`;
                if (!m) return <td key={i} className="is-void"><span>—</span></td>;
                const title = `${month} · 组合 ${fpct(v, 2, true)} · 盈亏 ${signedMoney(m.pnl, zen)} · ${bench} ${fpct(b, 2, true)} · 超额 ${pp(v != null && b != null ? v - b : null, 2)}`;
                return (
                  <td key={i} className={`${m.partial ? 'is-mtd' : ''}${activeMonth === month ? ' is-active' : ''}`}>
                    <button type="button" style={cell(v)} title={title} aria-label={`${month} 收益 ${fpct(v, 2, true)}，${bench} ${fpct(b, 2, true)}，点击设为区间`} onClick={() => onPick(month)}>
                      <b>{fpct(v, 1, true)}</b>{m.partial && <em>MTD</em>}
                    </button>
                    <small>{fpct(b, 1, true)}</small>
                  </td>
                );
              })}
              <td className="is-ytd"><span style={cell(ytd, 30)} className="pf-matrix-ytd"><b>{fpct(ytd, 1, true)}</b></span><small>{fpct(ytdBench, 1, true)}</small></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type BridgeMode = 'gain' | 'capital';
interface Step { label: string; value: string; kind: 'total' | 'delta' }

function Bridges({ a, zen }: { a: StockAttribution; zen: boolean }) {
  const p = usePalette();
  const [mode, setMode] = useState<BridgeMode>('gain');
  const steps = useMemo<Step[] | null>(() => {
    if (a.unrealized_change == null) return null;
    if (mode === 'gain') {
      const deltas: Step[] = [
        { label: '已实现', value: a.realized_pnl, kind: 'delta' },
        { label: '未实现Δ', value: a.unrealized_change, kind: 'delta' },
        { label: '股息', value: a.net_dividends, kind: 'delta' },
        { label: '利息', value: a.interest, kind: 'delta' },
        { label: '其他费用', value: neg(a.other_fees), kind: 'delta' },
        { label: '税', value: neg(a.taxes), kind: 'delta' },
      ];
      return [...deltas, { label: '区间盈亏', value: sum(deltas.map((d) => d.value)), kind: 'total' }];
    }
    if (a.start_value == null || a.end_value == null) return null;
    return [
      { label: '期初净值', value: a.start_value, kind: 'total' },
      { label: '净出入金', value: a.net_deposits, kind: 'delta' },
      { label: '已实现', value: a.realized_pnl, kind: 'delta' },
      { label: '未实现Δ', value: a.unrealized_change, kind: 'delta' },
      { label: '股息+利息', value: add(a.net_dividends, a.interest), kind: 'delta' },
      { label: '费用税费', value: neg(add(a.other_fees, a.taxes)), kind: 'delta' },
      { label: '期末净值', value: a.end_value, kind: 'total' },
    ];
  }, [a, mode]);

  const chart = useMemo(() => {
    if (!steps) return null;
    let running = '0';
    const base: number[] = [], bars: { value: number; itemStyle: { color: string; borderRadius: number } }[] = [], levels: number[] = [], tops: number[] = [];
    for (const step of steps) {
      if (step.kind === 'total') {
        base.push(0);
        bars.push({ value: num(step.value) ?? 0, itemStyle: { color: p.spy, borderRadius: 3 } });
        running = step.value;
        tops.push(num(step.value) ?? 0);
      } else {
        const next = add(running, step.value);
        const low = sign(step.value) >= 0 ? running : next;
        base.push(num(low) ?? 0);
        bars.push({ value: Math.abs(num(step.value) ?? 0), itemStyle: { color: sign(step.value) >= 0 ? p.positive : p.negative, borderRadius: 3 } });
        tops.push(Math.max(num(running) ?? 0, num(next) ?? 0));
        running = next;
      }
      levels.push(num(running) ?? 0);
    }
    const totals = steps.filter((s) => s.kind === 'total').map((s) => Math.abs(num(s.value) ?? 0));
    const deltas = steps.filter((s) => s.kind === 'delta').map((s) => Math.abs(num(s.value) ?? 0));
    const maxTotal = Math.max(...totals, ...deltas, 0);
    const smallBases = steps.map((s, i) => ({ s, i })).filter(({ s }) => s.kind === 'delta' && Math.abs(num(s.value) ?? 0) * 8 < maxTotal).map(({ i }) => base[i] ?? 0);
    const useBreak = mode === 'capital' && smallBases.length > 0 && maxTotal / Math.max(...deltas.filter((d) => d * 8 < maxTotal), 1) > 8 && Math.min(...smallBases) > maxTotal * 0.2;
    const hi = useBreak ? Math.min(...smallBases) * 0.96 : 0;
    const lo = useBreak ? Math.max(Math.min(...totals.filter((t) => t > 0), hi) * 0.04, hi * 0.04) : 0;
    const axis = axisBase(p);
    const option = {
      grid: { left: 6, right: 10, top: 22, bottom: 4, containLabel: true },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, ...tooltipBase(p), formatter: (params: { dataIndex: number }[]) => {
        const step = steps[params[0]?.dataIndex ?? -1];
        return step ? `<strong>${escapeHTML(step.label)}</strong><br/>${escapeHTML(step.kind === 'total' ? money(step.value, zen) : signedMoney(step.value, zen))}` : '';
      } },
      xAxis: { type: 'category', data: steps.map((s) => s.label), ...axis, axisLabel: { ...axis.axisLabel, interval: 0, fontSize: 10.5 } },
      yAxis: {
        type: 'value', ...axis, scale: false,
        axisLabel: { ...axis.axisLabel, formatter: zen ? () => '' : (v: number) => compactMoney(String(Math.round(v)), false) },
        ...(useBreak ? {
          breaks: [{ start: lo, end: hi, gap: '6%' }],
          breakArea: { zigzagAmplitude: 3, expandOnClick: true, itemStyle: { color: p.sunken, borderColor: p.border } },
        } : {}),
      },
      series: [
        { type: 'bar', stack: 'w', data: base, itemStyle: { color: 'transparent' }, emphasis: { disabled: true }, silent: true, barMaxWidth: 38 },
        { type: 'bar', stack: 'w', data: bars, barMaxWidth: 38,
          label: { show: !zen, position: 'top', color: p.muted, fontSize: 10.5, fontFamily: p.mono, formatter: (params: { dataIndex: number }) => {
            const step = steps[params.dataIndex];
            return step ? compactMoney(step.value, false, step.kind === 'delta') : '';
          } } },
        { type: 'line', data: levels, step: 'end', symbol: 'none', silent: true, lineStyle: { color: p.quiet, width: 1, type: 'dashed', opacity: 0.7 }, z: 1 },
      ],
    };
    return { option, useBreak };
  }, [steps, p, zen, mode]);

  const residual = useMemo(() => {
    if (a.start_value == null || a.end_value == null || a.unrealized_change == null) return null;
    const rebuilt = sum([a.start_value, a.net_deposits, a.realized_pnl, a.unrealized_change, a.net_dividends, a.interest, neg(a.other_fees), neg(a.taxes)]);
    return sub(rebuilt, a.end_value);
  }, [a]);

  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2>{mode === 'gain' ? '收益桥' : '资金桥'}</h2><p>{mode === 'gain' ? '区间盈亏由哪几项构成' : `期初 → 出入金 → 各项损益 → 期末${chart?.useBreak ? ' · 量级悬殊已启用断轴（点击断口可展开）' : ''}`}</p></div>
        <Segmented label="桥类型" value={mode} onChange={setMode} size="sm" options={[{ value: 'gain', label: '收益桥' }, { value: 'capital', label: '资金桥' }]} />
      </div>
      {!steps || !chart ? <Empty title="缺少行情，暂无法完成归因">刷新收盘价或手动改价后重试。</Empty> : <>
        <EChart option={chart.option} label={`${mode === 'gain' ? '收益桥' : '资金桥'}瀑布图`} />
        <p className="pf-muted">交易佣金 {money(a.trading_fees, zen)} 已计入买卖成本，不重复扣减。</p>
        <div className="pf-bridge">
          {steps.map((s) => <div key={s.label}><span>{s.label}</span><span className={`num ${s.kind === 'delta' ? tone(s.value) : ''}`}>{s.kind === 'total' ? money(s.value, zen) : signedMoney(s.value, zen)}</span></div>)}
          {residual != null && <div className={sign(residual) === 0 ? 'is-ok' : 'is-bad'}>
            <span>{sign(residual) === 0 ? <CheckCircle2 size={13} aria-hidden="true" /> : <XCircle size={13} aria-hidden="true" />}对账尾差（期初 + 各项 − 期末）</span>
            <span className="num">{money(residual, zen)}{sign(residual) === 0 ? ' ✓' : ' 未对平'}</span>
          </div>}
        </div>
      </>}
    </article>
  );
}

function ContributionCard({ items, closedSymbols, zen, onPick }: { items: StockContribution[]; closedSymbols: Set<string>; zen: boolean; onPick: (symbol: string) => void }) {
  const p = usePalette();
  const rows = useMemo(() => items.map((c) => ({ ...c, total: add(add(c.realized_pnl, c.unrealized_pnl ?? '0'), c.net_dividends) }))
    .sort((x, y) => (num(y.total) ?? 0) - (num(x.total) ?? 0)), [items]);
  const option = useMemo(() => {
    const axis = axisBase(p);
    const label = (r: typeof rows[number]) => `${r.symbol}${closedSymbols.has(r.symbol) ? ' · 清' : ''}`;
    return {
      grid: { left: 4, right: 12, top: 26, bottom: 4, containLabel: true },
      legend: { top: 0, right: 0, textStyle: { color: p.muted, fontSize: 11 }, itemWidth: 12, itemHeight: 8, data: ['已实现', '未实现', '净股息'] },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, ...tooltipBase(p), formatter: (params: { dataIndex: number }[]) => {
        const r = rows[params[0]?.dataIndex ?? -1];
        if (!r) return '';
        return `<strong>${escapeHTML(label(r))}</strong><br/>已实现 ${escapeHTML(signedMoney(r.realized_pnl, zen))}<br/>未实现 ${escapeHTML(signedMoney(r.unrealized_pnl, zen))}<br/>净股息 ${escapeHTML(signedMoney(r.net_dividends, zen))}<br/><b>合计 ${escapeHTML(signedMoney(r.total, zen))}</b>`;
      } },
      xAxis: { type: 'value', ...axis, min: (e: { min: number; max: number }) => (e.min < 0 ? e.min - Math.max(e.max, 1) * 0.12 : 0),
        axisLabel: { ...axis.axisLabel, formatter: zen ? () => '' : (v: number) => compactMoney(String(Math.round(v)), false) } },
      yAxis: { type: 'category', inverse: true, data: rows.map(label), ...axis, axisLabel: { color: p.text, fontFamily: p.mono, fontSize: 11, fontWeight: 600 } },
      series: [
        { name: '已实现', type: 'bar', stack: 'c', stackStrategy: 'samesign', data: rows.map((r) => num(r.realized_pnl) ?? 0), itemStyle: { color: p.accent }, barWidth: '56%' },
        { name: '未实现', type: 'bar', stack: 'c', stackStrategy: 'samesign', data: rows.map((r) => num(r.unrealized_pnl) ?? 0), itemStyle: { color: alphaHex(p.accent, 0.45) } },
        { name: '净股息', type: 'bar', stack: 'c', stackStrategy: 'samesign', data: rows.map((r) => num(r.net_dividends) ?? 0), itemStyle: { color: p.dividend } },
        { name: '合计', type: 'bar', barGap: '-100%', silent: true, itemStyle: { color: 'transparent' }, tooltip: { show: false },
          data: rows.map((r) => {
            const v = num(r.total) ?? 0;
            return { value: v, label: { show: true, position: v >= 0 ? 'right' : 'left', color: v >= 0 ? p.positive : p.negative, fontFamily: p.mono, fontSize: 11,
              formatter: zen ? '' : compactMoney(r.total, false, true) } };
          }) },
      ],
    };
  }, [rows, p, zen, closedSymbols]);
  const onEvents = useMemo(() => ({ click: (params: { name?: string }) => { const sym = params.name?.split(' ')[0]; if (sym) onPick(sym); } }), [onPick]);
  return (
    <article className="pf-card">
      <div className="pf-card-head"><div><h2>个股总贡献</h2><p>已实现 + 未实现 + 净股息 · 正负分开堆叠 · 点击跳持仓</p></div></div>
      {rows.length === 0 ? <Empty title="区间内暂无标的贡献" />
        : <EChart option={option} onEvents={onEvents} label={`个股贡献排行：${rows.slice(0, 6).map((r) => r.symbol).join('、')}`} size={rows.length > 9 ? 'lg' : 'md'} />}
    </article>
  );
}

function IncomeCard({ months, equity, zen, accountScope, filter, rangeKey, rev }: {
  months: StockMonthlyDividend[]; equity: StockEquityPoint[]; zen: boolean; accountScope: string; filter: { date_from?: string; date_to?: string }; rangeKey: string; rev: number;
}) {
  const p = usePalette();
  const [mode, setMode] = useState<'type' | 'symbol'>('type');
  const acts = useLoader(mode === 'symbol' ? `inc:${accountScope}:${rangeKey}:${rev}` : 'inc:off', (signal) => mode === 'symbol'
    ? api.listStockActivities({ ...(accountScope ? { account_id: accountScope } : {}), ...filter, activity_types: 'DIVIDEND,TAX', limit: 0 }, signal)
    : Promise.resolve(null));
  const ttm = useMemo(() => months.map((_, i) => sum(months.slice(Math.max(0, i - 11), i + 1).map((m) => add(m.net_dividends, m.interest)))), [months]);
  const ttmTotal = ttm.at(-1) ?? '0';
  const avgNav = useMemo(() => {
    const recent = equity.slice(-252).map((pt) => num(pt.net_worth)).filter((v): v is number => v != null);
    return recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : null;
  }, [equity]);
  const yieldPct = avgNav ? ((num(ttmTotal) ?? 0) / avgNav) * 100 : null;
  const bySymbol = useMemo(() => {
    const list: StockActivity[] = acts.data?.activities ?? [];
    const symbols = new Map<string, Map<string, string>>();
    for (const a of list) {
      if (!a.symbol) continue;
      const month = a.occurred_at.slice(0, 7);
      const row = symbols.get(a.symbol) ?? new Map<string, string>();
      row.set(month, add(row.get(month) ?? '0', a.net_amount));
      symbols.set(a.symbol, row);
    }
    return symbols;
  }, [acts.data]);
  const option = useMemo(() => {
    const axis = axisBase(p);
    const labels = months.map((m) => m.month.slice(2).replace('-', '/'));
    const money0 = zen ? () => '' : (v: number) => compactMoney(String(Math.round(v)), false);
    const tooltip = { trigger: 'axis', ...tooltipBase(p), formatter: (params: { dataIndex: number; seriesName: string }[]) => {
      const i = params[0]?.dataIndex ?? -1;
      const m = months[i];
      if (!m) return '';
      if (mode === 'symbol') {
        const rows = [...bySymbol.entries()].map(([s, row]) => [s, row.get(m.month) ?? '0'] as const).filter(([, v]) => sign(v) !== 0);
        return `<strong>${escapeHTML(m.month)}</strong><br/>${rows.map(([s, v]) => `${escapeHTML(s)} ${escapeHTML(signedMoney(v, zen))}`).join('<br/>') || '无'}`;
      }
      return `<strong>${escapeHTML(m.month)}</strong><br/>股息 ${escapeHTML(money(m.net_dividends, zen))}<br/>利息 ${escapeHTML(money(m.interest, zen))}<br/>TTM ${escapeHTML(money(ttm[i] ?? null, zen))}`;
    } };
    const stackSeries = mode === 'type'
      ? [
        { name: '股息', type: 'bar', stack: 'inc', data: months.map((m) => num(m.net_dividends) ?? 0), itemStyle: { color: p.dividend, borderRadius: [0, 0, 0, 0] }, barMaxWidth: 26 },
        { name: '利息', type: 'bar', stack: 'inc', data: months.map((m) => num(m.interest) ?? 0), itemStyle: { color: p.interest, borderRadius: [3, 3, 0, 0] }, barMaxWidth: 26 },
      ]
      : [...bySymbol.entries()].map(([symbol, row], i) => ({ name: symbol, type: 'bar', stack: 'inc', barMaxWidth: 26,
        data: months.map((m) => num(row.get(m.month) ?? '0') ?? 0), itemStyle: { color: p.series[i % p.series.length] } }));
    return {
      grid: { left: 6, right: 6, top: 28, bottom: 4, containLabel: true },
      legend: { top: 0, left: 0, textStyle: { color: p.muted, fontSize: 11 }, itemWidth: 12, itemHeight: 8, type: 'scroll' },
      tooltip,
      xAxis: { type: 'category', data: labels, ...axis },
      yAxis: [
        { type: 'value', ...axis, axisLabel: { ...axis.axisLabel, formatter: money0 } },
        { type: 'value', ...axis, splitLine: { show: false }, axisLabel: { ...axis.axisLabel, formatter: money0 } },
      ],
      series: [...stackSeries,
        { name: 'TTM 滚动', type: 'line', yAxisIndex: 1, data: ttm.map((v) => num(v) ?? 0), symbol: 'none', smooth: false, lineStyle: { color: p.text, width: 1.4, type: 'dashed' }, itemStyle: { color: p.text } }],
    };
  }, [months, ttm, p, zen, mode, bySymbol]);
  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2>被动收入</h2><p>TTM 合计 <b>{money(ttmTotal, zen)}</b> · 收益率 {fpct(yieldPct, 2)}（TTM ÷ 平均净值）</p></div>
        <Segmented label="收入拆分" value={mode} onChange={setMode} size="sm" options={[{ value: 'type', label: '股息 / 利息' }, { value: 'symbol', label: '按标的' }]} />
      </div>
      {months.length === 0 ? <Empty title="暂无股息与利息" /> : mode === 'symbol' && acts.loading && !acts.data ? <Skeleton />
        : <EChart option={option} label={`月度被动收入柱状图，TTM 收益率 ${fpct(yieldPct, 2)}`} />}
    </article>
  );
}

const riskRows: { label: string; pick: (r: StockRiskMetrics) => string; relative?: boolean }[] = [
  { label: 'CAGR', pick: (r) => fpct(num(r.cagr_pct), 2, true) },
  { label: '年化波动率', pick: (r) => fpct(num(r.volatility_pct), 2) },
  { label: 'Sharpe', pick: (r) => num(r.sharpe)?.toFixed(2) ?? '—' },
  { label: 'Sortino', pick: (r) => num(r.sortino)?.toFixed(2) ?? '—' },
  { label: 'Calmar', pick: (r) => num(r.calmar)?.toFixed(2) ?? '—' },
  { label: '最大回撤', pick: (r) => fpct(-(num(r.max_drawdown_pct) ?? 0), 2) },
  { label: '最佳 / 最差日', pick: (r) => `${fpct(num(r.best_day_pct), 2, true)} / ${fpct(num(r.worst_day_pct), 2, true)}` },
  { label: '最佳 / 最差月', pick: (r) => `${fpct(num(r.best_month_pct), 2, true)} / ${fpct(num(r.worst_month_pct), 2, true)}` },
  { label: '月胜率', pick: (r) => (r.total_months ? `${r.positive_months}/${r.total_months}` : '—') },
  { label: 'Beta', pick: (r) => num(r.beta)?.toFixed(2) ?? '—', relative: true },
  { label: '相关性', pick: (r) => num(r.correlation)?.toFixed(2) ?? '—', relative: true },
  { label: '上行 / 下行捕获', pick: (r) => (r.up_capture_pct == null ? '—' : `${fpct(num(r.up_capture_pct), 0)} / ${fpct(num(r.down_capture_pct), 0)}`), relative: true },
  { label: '跟踪误差', pick: (r) => fpct(num(r.tracking_error_pct), 2), relative: true },
  { label: '信息比率', pick: (r) => num(r.information_ratio)?.toFixed(2) ?? '—', relative: true },
];

function RiskTable({ risk, riskFree, bench, pending }: { risk: StockRiskMetrics[]; riskFree: string; bench: Bench; pending: boolean }) {
  const cols = ['PORTFOLIO', 'SPY', 'QQQ'].map((series) => risk.find((r) => r.series === series) ?? null);
  const port = cols[0];
  const cell = (row: typeof riskRows[number], c: StockRiskMetrics | null, i: number) => {
    if (!c || (row.relative && i > 0)) return '—';
    // Relative metrics of the previous benchmark are never shown while the new one is computed.
    if (row.relative && pending) return <span className="pf-muted">重算中…</span>;
    return row.pick(c);
  };
  return (
    <article className="pf-card">
      <div className="pf-card-head"><div><h2>风险指标对照</h2><p>日收益 × 252 年化 · 无风险利率 {pct(riskFree, 2)} · {pending
        ? <span role="status">正在以 {bench} 为基准重算相对指标…</span> : <>相对指标以 {bench} 为基准</>} · 观察 {port?.observed_days ?? 0} 天</p></div></div>
      {risk.length === 0 ? <Empty title="数据不足以计算风险指标" /> : <TableRegion label="组合与基准风险指标" className="pf-table-wrap--flat">
        <table className="pf-table pf-table--dense pf-risk" aria-busy={pending}>
          <thead><tr><th scope="col">指标</th><th scope="col" className="num">组合</th><th scope="col" className="num">SPY</th><th scope="col" className="num">QQQ</th></tr></thead>
          <tbody>{riskRows.map((row) => (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              {cols.map((c, i) => <td key={i} className={`num${i === 0 ? ' is-strong' : ''}`}>{cell(row, c, i)}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </TableRegion>}
    </article>
  );
}

/**
 * Performance for one benchmark. Only the portfolio's relative risk metrics depend on it (computed
 * server-side via `?benchmark=`), so while a SPY ⇄ QQQ switch reloads, the rest of the tear sheet keeps
 * the last response for the same account / range / ledger revision and `riskPending` flags the stale
 * relative metrics instead of showing them.
 */
function useBenchPerformance(filter: StockFilter, baseKey: string, benchmark: Bench, ready: boolean) {
  const perf = useLoader(ready ? `perf:${baseKey}:${benchmark}` : 'perf:wait-benchmark',
    (signal) => ready ? api.getStockPerformance({ ...filter, benchmark }, signal) : Promise.resolve(null));
  const [settled, setSettled] = useState<{ baseKey: string; data: StockPerformance } | null>(null);
  useEffect(() => {
    if (perf.data) setSettled({ baseKey, data: perf.data });
  }, [perf.data, baseKey]);
  const fallback = !perf.data && !perf.error && settled?.baseKey === baseKey ? settled.data : null;
  return { data: perf.data ?? fallback, riskPending: fallback !== null, error: perf.error, reload: perf.reload };
}
