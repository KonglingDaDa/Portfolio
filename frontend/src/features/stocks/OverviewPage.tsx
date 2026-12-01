import { useMemo, useState } from 'react';
import { AlertTriangle, Plus, RefreshCw } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { api } from '../../contracts/api';
import type { QuoteRefresh, StockAllocation, StockEquityPoint } from '../../contracts/types';
import { AccountBar } from './AccountBar';
import { EChart, axisBase, escapeHTML, tooltipBase, usePalette } from './charts';
import { errorText, money, pct, signedMoney, tone } from './lib/format';
import { useLoader, useStockAccounts } from './lib/hooks';
import { Empty, Kpi, Notice, PageHead, Segmented, Skeleton } from './ui';

const classLabels: Record<string, string> = { CASH: '现金', STOCK: '个股', ETF: 'ETF', FUTURES: '期货' };
type CurveMode = 'return' | 'networth';
type AllocMode = 'SYMBOL' | 'ASSET_CLASS';

export function StockOverviewPage() {
  const { prefs, navigate } = useAppShell();
  const zen = prefs.zen_mode;
  const { selected } = useStockAccounts();
  const overview = useLoader(`overview:${selected}`, (signal) => api.getStockOverview(selected ? { account_id: selected } : {}, signal));
  const [refreshing, setRefreshing] = useState(false);
  const [refreshResult, setRefreshResult] = useState<{ ok: QuoteRefresh | null; error: string | null } | null>(null);
  const [curve, setCurve] = useState<CurveMode>('return');
  const [alloc, setAlloc] = useState<AllocMode>('SYMBOL');
  const data = overview.data;

  async function refreshQuotes() {
    setRefreshing(true);
    setRefreshResult(null);
    try {
      const ok = await api.refreshQuotes({ symbols: [] });
      setRefreshResult({ ok, error: null });
      overview.reload();
    } catch (e) {
      setRefreshResult({ ok: null, error: errorText(e) });
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <section className="pf-page" aria-labelledby="page-title">
      <PageHead title="股票总览" description="组合净值、现金水位、基准对比与仓位集中度一屏掌握。所有金额以 USD 计价。"
        actions={<>
          <button type="button" className="pf-btn" onClick={() => void refreshQuotes()} disabled={refreshing}>
            <RefreshCw size={14} aria-hidden="true" />{refreshing ? '正在拉取收盘价…' : '刷新公开收盘价'}
          </button>
          <button type="button" className="pf-btn pf-btn--primary" onClick={() => navigate('stocks-activities')}>
            <Plus size={14} aria-hidden="true" />记一笔股票流水
          </button>
        </>} />
      <AccountBar />
      {refreshResult && <RefreshSummary result={refreshResult} />}
      {overview.error && <Notice tone="error" title="总览加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={overview.reload}>重试</button>}>{overview.error}</Notice>}
      {!data && !overview.error && <div className="pf-kpis kpi-band kpi-band-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} />)}</div>}
      {data && <>
        <div className="pf-kpis kpi-band kpi-band-5">
          <Kpi label="总资产净值" value={money(data.net_worth, zen)} sub={data.net_worth == null ? '存在缺价持仓，暂无法估值' : '持仓市值 + 现金'} />
          <Kpi label="股票总市值" value={money(data.market_value, zen)} sub={`${data.allocations.filter((a) => a.dimension === 'SYMBOL').length} 个持仓标的`} />
          <Kpi label="可用现金" value={money(data.cash, zen)} sub={`占净值 ${pct(data.cash_pct, 1)}`} />
          <Kpi label="累计总收益" value={signedMoney(data.total_pnl, zen)} valueClass={tone(data.total_pnl)}
            sub={<>已实现 {signedMoney(data.realized_pnl, zen)} · 未实现 {signedMoney(data.unrealized_pnl, zen)}</>} />
          <Kpi label="当日涨跌" value={signedMoney(data.day_pnl, zen)} valueClass={tone(data.day_pnl)} sub="相对上一估值日" />
        </div>
        {(data.warnings.length > 0 || data.missing_quote_symbols.length > 0) && <div className="pf-stack">
          {data.warnings.length > 0 && <Notice tone="warn" title="仓位集中度预警">
            {data.warnings.map((w) => `${w.symbol} 占 ${pct(w.weight_pct, 1)}`).join('、')}，超过单票 {pct(data.warnings[0]?.threshold_pct ?? null, 0)} 上限，留意分散风险。
          </Notice>}
          {data.missing_quote_symbols.length > 0 && <Notice tone="warn" title="缺少收盘价"
            action={<button type="button" className="pf-btn pf-btn--sm" onClick={() => navigate('stocks-holdings')}>去手动改价</button>}>
            {data.missing_quote_symbols.join('、')} 暂无行情，相关市值与净值无法精确估算。可刷新公开收盘价或在持仓明细中离线手动改价。
          </Notice>}
        </div>}
        <div className="pf-grid-main">
          <article className="pf-card hero-scope pf-hero">
            <div className="pf-card-head">
              <div><h2>组合净值与基准对比</h2><p>累计收益率 vs SPY / QQQ（下方为水下回撤）</p></div>
              <Segmented label="曲线类型" value={curve} onChange={setCurve}
                options={[{ value: 'return', label: '累计收益 %' }, { value: 'networth', label: '净值 $' }]} />
            </div>
            {data.equity.length < 2
              ? <Empty art title="净值曲线需要至少两个估值日">先在「交易数据」录入入金与买入流水。</Empty>
              : <EquityChart points={data.equity} mode={curve} zen={zen} />}
          </article>
          <article className="pf-card">
            <div className="pf-card-head">
              <div><h2>资产分布</h2><p>按{alloc === 'SYMBOL' ? '持仓标的' : '资产类别'}占净值比例</p></div>
              <Segmented label="分布维度" value={alloc} onChange={setAlloc}
                options={[{ value: 'SYMBOL', label: '标的' }, { value: 'ASSET_CLASS', label: '类别' }]} />
            </div>
            <Allocation items={data.allocations.filter((a) => a.dimension === alloc || (alloc === 'SYMBOL' && a.dimension === 'ASSET_CLASS' && a.key === 'CASH'))} zen={zen} mode={alloc} />
          </article>
        </div>
      </>}
    </section>
  );
}

function RefreshSummary({ result }: { result: { ok: QuoteRefresh | null; error: string | null } }) {
  if (result.error) return <Notice tone="error" title="行情刷新失败">{result.error}（离线时可在持仓明细手动改价）</Notice>;
  const items = result.ok?.results ?? [];
  const failed = items.filter((i) => i.error && !i.quote);
  const cached = items.filter((i) => i.used_cache);
  const fresh = items.length - failed.length - cached.length;
  return (
    <Notice tone={failed.length ? 'warn' : 'ok'} title="收盘价已刷新">
      更新 {fresh} 个{cached.length ? `，沿用缓存 ${cached.length} 个` : ''}
      {failed.length ? `，失败 ${failed.length} 个（${failed.map((f) => f.symbol).join('、')}，可手动改价）` : ''}。
    </Notice>
  );
}

function num(value: string | null): number | null {
  return value == null ? null : Number(value);
}

function EquityChart({ points, mode, zen }: { points: StockEquityPoint[]; mode: CurveMode; zen: boolean }) {
  const p = usePalette(true);
  const option = useMemo(() => {
    const dates = points.map((pt) => pt.date);
    const showMoney = mode === 'networth';
    const lookup = new Map(points.map((pt) => [pt.date, pt]));
    const formatter = (params: unknown) => {
      const list = Array.isArray(params) ? params as { axisValue: string }[] : [];
      const day = list[0]?.axisValue ?? '';
      const pt = lookup.get(day);
      if (!pt) return '';
      const rows = showMoney
        ? [['组合净值', money(pt.net_worth, zen)]]
        : [['组合', pct(pt.portfolio_return_pct, 2, true)], ['SPY', pct(pt.spy_return_pct, 2, true)], ['QQQ', pct(pt.qqq_return_pct, 2, true)]];
      rows.push(['回撤', pct(pt.drawdown_pct, 2)]);
      return `<strong>${escapeHTML(day)}</strong><br/>${rows.map(([k, v]) => `${escapeHTML(k ?? '')}：<b>${escapeHTML(v ?? '')}</b>`).join('<br/>')}`;
    };
    const axis = axisBase(p);
    const top = showMoney
      ? [{ name: '组合净值', type: 'line', data: points.map((pt) => num(pt.net_worth)), showSymbol: false, smooth: false, lineStyle: { width: 2, color: p.accent }, itemStyle: { color: p.accent }, areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: `${p.accent}55` }, { offset: 1, color: `${p.accent}00` }] } } }]
      : [
        { name: '组合', type: 'line', data: points.map((pt) => num(pt.portfolio_return_pct)), showSymbol: false, lineStyle: { width: 2.2, color: p.accent }, itemStyle: { color: p.accent },
          areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: `${p.accent}55` }, { offset: 1, color: `${p.accent}00` }] } } },
        { name: 'SPY', type: 'line', data: points.map((pt) => num(pt.spy_return_pct)), showSymbol: false, connectNulls: true, lineStyle: { width: 1.4, type: 'dashed', color: p.spy }, itemStyle: { color: p.spy } },
        { name: 'QQQ', type: 'line', data: points.map((pt) => num(pt.qqq_return_pct)), showSymbol: false, connectNulls: true, lineStyle: { width: 1.4, type: 'dashed', color: p.qqq }, itemStyle: { color: p.qqq } },
      ];
    return {
      animation: false,
      legend: { top: 0, right: 0, textStyle: { color: p.muted, fontSize: 11 }, itemWidth: 14, itemHeight: 3, icon: 'rect' },
      tooltip: { trigger: 'axis', ...tooltipBase(p), formatter },
      axisPointer: { link: [{ xAxisIndex: 'all' }], lineStyle: { color: p.quiet } },
      grid: [{ left: 8, right: 12, top: 30, height: '58%', containLabel: true }, { left: 8, right: 12, top: '76%', bottom: 4, containLabel: true }],
      xAxis: [
        { type: 'category', data: dates, boundaryGap: false, ...axis, axisLabel: { show: false }, splitLine: { show: false } },
        { type: 'category', data: dates, boundaryGap: false, gridIndex: 1, ...axis, splitLine: { show: false } },
      ],
      yAxis: [
        { type: 'value', scale: true, ...axis, axisLabel: { ...axis.axisLabel, formatter: showMoney ? (zen ? () => '' : (v: number) => `$${Math.round(v).toLocaleString('en-US')}`) : '{value}%' } },
        { type: 'value', gridIndex: 1, max: 0, ...axis, splitNumber: 2, axisLabel: { ...axis.axisLabel, formatter: '{value}%' } },
      ],
      series: [
        ...top,
        { name: '回撤', type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: points.map((pt) => num(pt.drawdown_pct)), showSymbol: false, step: 'end',
          lineStyle: { width: 1, color: p.negative }, itemStyle: { color: p.negative }, areaStyle: { color: p.negative, opacity: .18 } },
      ],
    };
  }, [points, mode, zen, p]);
  return <EChart option={option} size="lg" label={mode === 'return' ? '组合与 SPY、QQQ 累计收益率对比折线及回撤图' : '组合净值曲线及回撤图'} />;
}

function Allocation({ items, zen, mode }: { items: StockAllocation[]; zen: boolean; mode: AllocMode }) {
  const p = usePalette();
  const sorted = useMemo(() => [...items].sort((a, b) => Number(b.weight_pct) - Number(a.weight_pct)), [items]);
  const option = useMemo(() => ({
    animation: false,
    color: p.series,
    tooltip: {
      trigger: 'item', ...tooltipBase(p),
      formatter: (params: unknown) => {
        const index = (params as { dataIndex?: number }).dataIndex ?? -1;
        const item = sorted[index];
        if (!item) return '';
        const name = mode === 'ASSET_CLASS' || item.key === 'CASH' ? classLabels[item.key] ?? item.label : `${item.key} · ${item.label}`;
        return `<strong>${escapeHTML(name)}</strong><br/>${escapeHTML(pct(item.weight_pct, 2))} · ${escapeHTML(money(item.market_value, zen))}`;
      },
    },
    series: [{
      type: 'pie', radius: ['56%', '82%'], center: ['50%', '50%'], avoidLabelOverlap: true, label: { show: false },
      itemStyle: { borderColor: p.surface, borderWidth: 2 },
      data: sorted.map((a) => ({ name: a.key, value: Math.max(Number(a.weight_pct), 0) })),
    }],
  }), [sorted, p, zen, mode]);
  if (sorted.length === 0) return <Empty title="暂无持仓或现金">录入入金后这里会显示分布。</Empty>;
  return (
    <>
      <EChart option={option} size="sm" label={`资产分布环形图：${sorted.map((a) => `${a.key} ${pct(a.weight_pct, 1)}`).join('，')}`} />
      <div className="pf-alloc">
        {sorted.map((a, i) => (
          <div className="pf-alloc-row" key={a.key}>
            <span><span aria-hidden="true" className="pf-alloc-dot" style={{ background: p.series[i % p.series.length] }} />
              {mode === 'ASSET_CLASS' || a.key === 'CASH' ? classLabels[a.key] ?? a.label : <><strong>{a.key}</strong> <span className="pf-muted">{a.label}</span></>}
              {Number(a.weight_pct) > 15 && a.key !== 'CASH' && mode === 'SYMBOL' && <AlertTriangle size={12} className="is-warn" aria-label="超过 15% 集中度阈值" style={{ marginInlineStart: '.3rem', verticalAlign: '-1px' }} />}
            </span>
            <span className="num">{pct(a.weight_pct, 1)} <span className="pf-muted">{money(a.market_value, zen)}</span></span>
            <span className="bar" aria-hidden="true"><i style={{ inlineSize: `${Math.min(Math.max(Number(a.weight_pct), 0), 100)}%`, background: p.series[i % p.series.length] }} /></span>
          </div>
        ))}
      </div>
    </>
  );
}
