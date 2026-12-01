import { useMemo, useState } from 'react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { api } from '../../contracts/api';
import type { StockAttribution, StockContribution, StockMonthlyDividend, StockMonthlyReturn } from '../../contracts/types';
import { AccountBar } from './AccountBar';
import { EChart, axisBase, escapeHTML, tooltipBase, usePalette } from './charts';
import type { Palette } from './charts';
import { add, neg, sign, sub, sum } from './lib/decimal';
import { money, pct, signedMoney, tone } from './lib/format';
import { useLoader, useStockAccounts } from './lib/hooks';
import { Empty, Kpi, Notice, PageHead, Segmented, Skeleton, TableRegion } from './ui';

type Range = 'ALL' | 'YTD' | '1Y' | '6M';
const ranges: readonly { value: Range; label: string }[] = [
  { value: 'ALL', label: '全部' }, { value: 'YTD', label: '今年' }, { value: '1Y', label: '近 1 年' }, { value: '6M', label: '近 6 个月' },
];

function rangeStart(range: Range): string | undefined {
  const now = new Date();
  if (range === 'ALL') return undefined;
  if (range === 'YTD') return `${now.getFullYear()}-01-01`;
  const d = new Date(now);
  d.setMonth(d.getMonth() - (range === '1Y' ? 12 : 6));
  return d.toISOString().slice(0, 10);
}

export function StockPerformancePage() {
  const { prefs } = useAppShell();
  const zen = prefs.zen_mode;
  const { selected } = useStockAccounts();
  const [range, setRange] = useState<Range>('ALL');
  const from = rangeStart(range);
  const perf = useLoader(`perf:${selected}:${range}`, (signal) => api.getStockPerformance({
    ...(selected ? { account_id: selected } : {}), ...(from ? { date_from: from } : {}),
  }, signal));
  const data = perf.data;
  const a = data?.attribution;
  return (
    <section className="pf-page" aria-labelledby="page-title">
      <PageHead title="收益分析" description="TWR 剔除出入金衡量选股能力，IRR 反映资金时点的真实回报；归因拆解净值从哪里来。"
        actions={<Segmented label="统计区间" value={range} onChange={setRange} options={ranges} />} />
      <AccountBar />
      {perf.error && <Notice tone="error" title="收益分析加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={perf.reload}>重试</button>}>{perf.error}</Notice>}
      {!data && !perf.error && <div className="pf-kpis kpi-band kpi-band-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} />)}</div>}
      {data && a && <>
        <div className="pf-kpis kpi-band kpi-band-5">
          <Kpi label="时间加权收益率 TWR" value={pct(data.twr, 2, true)} valueClass={tone(data.twr)} sub="剔除出入金影响 · 衡量选股能力" />
          <Kpi label="资金加权收益率 IRR" value={pct(data.irr, 2, true)} valueClass={tone(data.irr)} sub="年化 · 计入入金时点" />
          <Kpi label="最大回撤" value={data.max_drawdown_pct == null ? '—' : pct(neg(data.max_drawdown_pct.replace('-', '')), 2)} valueClass="is-neg" sub="区间内净值峰谷跌幅" />
          <Kpi label="累计净分红" value={money(a.net_dividends, zen)} sub={`利息 ${money(a.interest, zen)}`} />
          <Kpi label="总资本利得" value={signedMoney(a.capital_gains, zen)} valueClass={tone(a.capital_gains)} sub="已实现 + 未实现价差" />
        </div>
        <div className="pf-grid-2">
          <article className="pf-card">
            <div className="pf-card-head"><div><h2>收益归因瀑布</h2><p>期初净值 + 净入金 + 资本利得 + 净分红 + 利息 − 手续费 − 税 = 期末净值</p></div></div>
            <Waterfall a={a} zen={zen} />
          </article>
          <article className="pf-card">
            <div className="pf-card-head"><div><h2>月度股息与利息</h2><p>按到账月份汇总的税后现金收入</p></div></div>
            <DividendBars months={data.monthly_dividends} zen={zen} />
          </article>
        </div>
        <article className="pf-card">
          <div className="pf-card-head"><div><h2>月度收益率热力图</h2><p>按月时间加权收益率（%），绿涨红跌，颜色越深幅度越大</p></div></div>
          <MonthlyHeatmap months={data.monthly_returns} />
        </article>
        <article className="pf-card">
          <div className="pf-card-head"><div><h2>分标的盈亏贡献</h2><p>区间内已实现、未实现与净分红合计，按总贡献排序</p></div></div>
          <Contributions items={data.contributions} zen={zen} />
        </article>
      </>}
    </section>
  );
}

function Waterfall({ a, zen }: { a: StockAttribution; zen: boolean }) {
  const p = usePalette();
  const steps = useMemo(() => {
    if (a.start_value == null || a.end_value == null || a.capital_gains == null) return null;
    return [
      { label: '期初净值', value: a.start_value, kind: 'total' as const },
      { label: '净入金', value: a.net_deposits, kind: 'delta' as const },
      { label: '资本利得', value: a.capital_gains, kind: 'delta' as const },
      { label: '净分红', value: a.net_dividends, kind: 'delta' as const },
      { label: '利息', value: a.interest, kind: 'delta' as const },
      { label: '手续费', value: neg(a.fees), kind: 'delta' as const },
      { label: '税', value: neg(a.taxes), kind: 'delta' as const },
      { label: '期末净值', value: a.end_value, kind: 'total' as const },
    ];
  }, [a]);
  const option = useMemo(() => {
    if (!steps) return null;
    let running = '0';
    const base: number[] = [];
    const bars: { value: number; itemStyle: { color: string } }[] = [];
    for (const step of steps) {
      if (step.kind === 'total') {
        base.push(0);
        bars.push({ value: Number(step.value), itemStyle: { color: p.spy } });
        running = step.value;
      } else {
        const next = add(running, step.value);
        const low = sign(step.value) >= 0 ? running : next;
        base.push(Number(low));
        bars.push({ value: Math.abs(Number(step.value)), itemStyle: { color: sign(step.value) >= 0 ? p.positive : p.negative } });
        running = next;
      }
    }
    const axis = axisBase(p);
    return {
      animation: false,
      grid: { left: 8, right: 8, top: 12, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow' }, ...tooltipBase(p),
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params as { dataIndex: number }[] : [];
          const step = steps[list[0]?.dataIndex ?? -1];
          if (!step) return '';
          const text = step.kind === 'total' ? money(step.value, zen) : signedMoney(step.value, zen);
          return `<strong>${escapeHTML(step.label)}</strong><br/>${escapeHTML(text)}`;
        },
      },
      xAxis: { type: 'category', data: steps.map((s) => s.label), ...axis, axisLabel: { ...axis.axisLabel, interval: 0, fontSize: 10 } },
      yAxis: { type: 'value', ...axis, axisLabel: { ...axis.axisLabel, formatter: zen ? () => '' : (v: number) => `$${Math.round(v).toLocaleString('en-US')}` } },
      series: [
        { type: 'bar', stack: 'w', data: base, itemStyle: { color: 'transparent' }, emphasis: { disabled: true }, silent: true },
        { type: 'bar', stack: 'w', data: bars, barMaxWidth: 34, itemStyle: { borderRadius: 3 } },
      ],
    };
  }, [steps, p, zen]);
  if (!steps || !option) return <Empty title="缺少行情，暂无法完成归因">刷新收盘价或手动改价后重试。</Empty>;
  const check = sub(sum(steps.slice(0, -1).map((s) => s.value)), a.end_value ?? '0');
  return (
    <>
      <EChart option={option} label="收益归因瀑布图" />
      <div className="pf-bridge">
        {steps.map((s) => <div key={s.label}><span>{s.label}</span><span className={`num ${s.kind === 'delta' ? tone(s.value) : ''}`}>{s.kind === 'total' ? money(s.value, zen) : signedMoney(s.value, zen)}</span></div>)}
      </div>
      {sign(check) !== 0 && <p className="pf-muted is-warn">归因尾差 {money(check, zen)}（未分类的现金变动）</p>}
    </>
  );
}

function DividendBars({ months, zen }: { months: StockMonthlyDividend[]; zen: boolean }) {
  const p = usePalette();
  const option = useMemo(() => {
    const axis = axisBase(p);
    return {
      animation: false,
      legend: { top: 0, right: 0, textStyle: { color: p.muted, fontSize: 11 }, itemWidth: 10, itemHeight: 10 },
      grid: { left: 8, right: 8, top: 28, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow' }, ...tooltipBase(p),
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params as { dataIndex: number }[] : [];
          const m = months[list[0]?.dataIndex ?? -1];
          if (!m) return '';
          return `<strong>${escapeHTML(m.month)}</strong><br/>净分红：<b>${escapeHTML(money(m.net_dividends, zen))}</b><br/>利息：<b>${escapeHTML(money(m.interest, zen))}</b>`;
        },
      },
      xAxis: { type: 'category', data: months.map((m) => m.month), ...axis },
      yAxis: { type: 'value', ...axis, axisLabel: { ...axis.axisLabel, formatter: zen ? () => '' : (v: number) => `$${v}` } },
      series: [
        { name: '净分红', type: 'bar', stack: 'cash', data: months.map((m) => Number(m.net_dividends)), itemStyle: { color: p.accent }, barMaxWidth: 26 },
        { name: '利息', type: 'bar', stack: 'cash', data: months.map((m) => Number(m.interest)), itemStyle: { color: p.spy }, barMaxWidth: 26 },
      ],
    };
  }, [months, p, zen]);
  if (months.length === 0) return <Empty title="区间内暂无股息或利息" />;
  const total = sum(months.map((m) => add(m.net_dividends, m.interest)));
  return <><EChart option={option} label={`月度股息与利息柱状图，共 ${months.length} 个月`} /><p className="pf-muted">区间合计 {money(total, zen)}</p></>;
}

function heatColor(p: Palette, value: number | null): { background: string; color: string } | undefined {
  if (value == null) return undefined;
  const intensity = Math.min(Math.abs(value) / 8, 1);
  const base = value >= 0 ? p.positive : p.negative;
  // Tint stays light enough that body text keeps ≥4.5:1 contrast at every intensity, in both themes.
  const alpha = Math.round((0.12 + intensity * 0.33) * 100);
  return { background: `color-mix(in srgb, ${base} ${alpha}%, transparent)`, color: p.text };
}

function MonthlyHeatmap({ months }: { months: StockMonthlyReturn[] }) {
  const p = usePalette();
  const years = useMemo(() => {
    const byYear = new Map<string, Map<number, string | null>>();
    for (const m of months) {
      const [year = '', month = '1'] = m.month.split('-');
      if (!byYear.has(year)) byYear.set(year, new Map());
      byYear.get(year)?.set(Number(month), m.return_pct);
    }
    return [...byYear.entries()].sort(([x], [y]) => y.localeCompare(x));
  }, [months]);
  if (years.length === 0) return <Empty title="暂无月度收益" />;
  return (
    <div role="region" aria-label="月度收益率热力表" tabIndex={0} style={{ overflowX: 'auto' }}>
      <table className="pf-heat" role="table" style={{ display: 'grid' }}>
        <caption className="pf-muted" style={{ gridColumn: '1 / -1', textAlign: 'start' }}>年度一栏为各月收益率连乘复利</caption>
        <thead style={{ display: 'contents' }}><tr style={{ display: 'contents' }}>
          <th className="h" scope="col">年份</th>
          {Array.from({ length: 12 }, (_, i) => <th key={i} className="h" scope="col">{i + 1}月</th>)}
          <th className="h" scope="col">年度</th>
        </tr></thead>
        <tbody style={{ display: 'contents' }}>
          {years.map(([year, values]) => {
            const known = [...values.values()].filter((v): v is string => v != null);
            const compounded = known.length ? (known.reduce((acc, v) => acc * (1 + Number(v) / 100), 1) - 1) * 100 : null;
            return (
              <tr key={year} style={{ display: 'contents' }}>
                <th className="y" scope="row">{year}</th>
                {Array.from({ length: 12 }, (_, i) => {
                  const v = values.get(i + 1);
                  const n = v == null ? null : Number(v);
                  return <td key={i} className={`c${v == null ? ' is-empty' : ''}`} style={heatColor(p, n)}>{v == null ? '·' : pct(v, 1)}</td>;
                })}
                <td className="c" style={{ ...heatColor(p, compounded), fontWeight: 700 }}>{compounded == null ? '—' : `${compounded >= 0 ? '' : '−'}${Math.abs(compounded).toFixed(1)}%`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Contributions({ items, zen }: { items: StockContribution[]; zen: boolean }) {
  const rows = useMemo(() => items.map((c) => ({ ...c, total: add(add(c.realized_pnl, c.unrealized_pnl ?? '0'), c.net_dividends) }))
    .sort((x, y) => Number(y.total) - Number(x.total)), [items]);
  if (rows.length === 0) return <Empty title="区间内暂无标的贡献" />;
  const max = Math.max(...rows.map((r) => Math.abs(Number(r.total))), 1);
  return (
    <TableRegion label="分标的盈亏贡献排行">
      <table className="pf-table">
        <thead><tr>
          <th scope="col">#</th><th scope="col">标的</th>
          <th scope="col" className="num">已实现</th><th scope="col" className="num">未实现</th>
          <th scope="col" className="num">净分红</th><th scope="col" className="num">总贡献</th>
          <th scope="col" style={{ minInlineSize: '9rem' }}>贡献占比</th>
        </tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={r.symbol}>
            <td className="pf-muted">{i + 1}</td>
            <th scope="row">{r.symbol}</th>
            <td className={`num ${tone(r.realized_pnl)}`}>{signedMoney(r.realized_pnl, zen)}</td>
            <td className={`num ${tone(r.unrealized_pnl)}`}>{signedMoney(r.unrealized_pnl, zen)}</td>
            <td className="num">{money(r.net_dividends, zen)}</td>
            <td className={`num ${tone(r.total)}`}><strong>{signedMoney(r.total, zen)}</strong></td>
            <td aria-hidden="true">
              <span style={{ display: 'block', blockSize: '.4rem', borderRadius: 999, inlineSize: `${(Math.abs(Number(r.total)) / max) * 100}%`,
                background: sign(r.total) >= 0 ? 'var(--positive)' : 'var(--negative)' }} />
            </td>
          </tr>
        ))}</tbody>
      </table>
    </TableRegion>
  );
}
