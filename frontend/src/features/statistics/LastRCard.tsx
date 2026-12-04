import { InfoTip } from '../../components/ui/InfoTip';
import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ArrowUpRight, BarChart3, Triangle, X } from 'lucide-react';
import type { AnalyticsDimension, AnalyticsFilter, DimensionBucket, Last100RBar, Theme } from '../../contracts/types';
import type { TradeRef, TradeTarget } from './index';
import { AttributionPanel, attributionOptions } from './AttributionPanel';
import { classifyCloseOutcome } from '../../components/trade/closeOutcome';
import type { AttributionDimension } from './AttributionPanel';
import { cmp, div, fromInt, parseDec, sign, sumDecimals, toFixed } from './shared/decimal';
import type { Dec } from './shared/decimal';
import { useEChart } from './shared/echarts';
import type { ChartOption } from './shared/echarts';
import { fmtMoney, fmtPct, fmtR, num, tone, toneClass, weekdayLabel } from './shared/format';
import { alpha, escapeHTML, useThemeColors } from './shared/hooks';
import { Empty, ErrorBanner, GradeBadge, Loading, Segmented } from './shared/ui';

export type RWindow = 50 | 100 | 0;
type View = 'r' | 'attr';
interface Props {
  bars: Last100RBar[] | null; loading: boolean; error: string | null; onRetry: () => void;
  window: RWindow; onWindow: (w: RWindow) => void; zen: boolean; theme: Theme; asOf: string | null;
  onOpenTrade: (target: TradeTarget, trade: TradeRef) => void;
  /** Second view of the same card: the current filter's P&L by one dimension, drilling into #history. */
  attribution: { query: AnalyticsFilter; caption: string; onDrill: (dimension: AnalyticsDimension, bucket: DimensionBucket) => void };
}

/** Two clicks on the same bar within this window count as a double-click (ECharts only reports clicks here). */
const DOUBLE_CLICK_MS = 400;
const VIEWS: readonly View[] = ['r', 'attr'];
const tabId = (v: View) => `ix-lastr-tab-${v}`;
const panelId = (v: View) => `ix-lastr-panel-${v}`;

export function LastRCard({ bars, loading, error, onRetry, window: size, onWindow, zen, theme, asOf, onOpenTrade, attribution }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const colors = useThemeColors(host, theme);
  const [view, setView] = useState<View>('r');
  const [dimension, setDimension] = useState<AttributionDimension>('SETUP');
  const tabs = useRef<Partial<Record<View, HTMLButtonElement | null>>>({});
  const [pick, setPick] = useState<{ data: Last100RBar[]; index: number } | null>(null);
  const lastClick = useRef<{ index: number; at: number } | null>(null);
  const data = useMemo(() => bars ?? [], [bars]);
  // A pick belongs to the series it was made on; a new window or filter clears it without an effect.
  const focused = pick && pick.data === data ? pick.index : null;
  const setFocused = (index: number | null) => setPick(index === null ? null : { data, index });

  const stats = useMemo(() => {
    let wins = 0, losses = 0, breakeven = 0;
    let best: Dec | null = null, worst: Dec | null = null;
    for (const b of data) {
      const d = parseDec(b.realized_r);
      if (!d) continue;
      // Canonical rule: an explicit close outcome decides; unset trades fall back to the R sign.
      const c = classifyCloseOutcome(b.close_outcome, sign(d));
      if (c > 0) wins++; else if (c < 0) losses++; else breakeven++;
      if (!best || cmp(d, best) > 0) best = d;
      if (!worst || cmp(d, worst) < 0) worst = d;
    }
    const total = sumDecimals(data.map((b) => b.realized_r));
    const avg = data.length ? div(total, fromInt(data.length), 6) : null;
    const rate = wins + losses ? div(fromInt(wins * 100), fromInt(wins + losses), 4) : null;
    return {
      total: toFixed(total, 6), wins, losses, breakeven,
      best: best ? toFixed(best, 6) : null, worst: worst ? toFixed(worst, 6) : null,
      avg: avg ? toFixed(avg, 6) : null, winRate: rate ? toFixed(rate, 4) : null,
      fCount: data.filter((b) => b.grade === 'F').length,
    };
  }, [data]);

  const option = useMemo<ChartOption | null>(() => {
    if (!colors || data.length === 0) return null;
    const labels = data.map((_, i) => `#${i + 1}`);
    const rs = data.map((b) => num(b.realized_r) ?? 0);
    const span = Math.max(2, ...rs) - Math.min(-1, ...rs);
    const reference = (y: number, text: string, strong = false) => {
      const tint = alpha(y > 0 ? colors.positive : colors.negative, 0.55);
      return {
        yAxis: y, name: text, label: { show: false },
        lineStyle: { color: strong ? colors.muted : tint, type: strong ? 'solid' as const : 'dashed' as const, width: strong ? 1.2 : 1 },
      };
    };
    return {
      // Re-highlighting a picked bar must not replay the entry animation.
      animation: focused === null,
      animationDuration: 380,
      textStyle: { fontFamily: 'inherit' },
      grid: { left: 46, right: 50, top: 48, bottom: data.length > 60 ? 58 : 30 },
      legend: { top: 0, left: 0, itemWidth: 14, itemHeight: 8, textStyle: { color: colors.muted, fontSize: 11 },
        data: ['Realized R', '滚动 20 单 E[R]', '滚动 20 单胜率'] },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'cross', crossStyle: { color: colors.quiet }, label: { backgroundColor: colors.raised, color: colors.text } },
        confine: true, backgroundColor: colors.heroBg, borderColor: colors.border, textStyle: { color: colors.heroText, fontSize: 12 },
        formatter: (params: unknown) => {
          const first = Array.isArray(params) ? params[0] : params;
          const i = typeof first === 'object' && first !== null && 'dataIndex' in first && typeof first.dataIndex === 'number' ? first.dataIndex : -1;
          const b = data[i];
          if (!b) return '';
          const color = (v: string | null) => (tone(v) === 'negative' ? colors.heroNegative : colors.heroPositive);
          return `<div style="min-width:190px;line-height:1.6;font-size:12px">
            <div style="font-weight:700">第 ${i + 1} 单 · ${escapeHTML(b.trading_day)} · ${escapeHTML(b.symbol)}
              <span style="margin-left:4px;padding:0 6px;border-radius:9px;border:1px solid ${b.grade === 'F' ? colors.negative : colors.border};color:${b.grade === 'F' ? colors.heroNegative : colors.heroMuted}">${b.grade === 'NONE' ? '未评' : escapeHTML(b.grade)}</span></div>
            <div>Realized R <b style="float:right;color:${color(b.realized_r)}">${escapeHTML(fmtR(b.realized_r))}</b></div>
            <div>净盈亏 <b style="float:right;color:${color(b.net_pnl)}">${escapeHTML(fmtMoney(b.net_pnl, zen))}</b></div>
            <div>滚动胜率 <b style="float:right">${escapeHTML(fmtPct(b.rolling_win_rate))}</b></div>
            <div>滚动期望 E[R] <b style="float:right;color:${color(b.rolling_expectancy)}">${escapeHTML(fmtR(b.rolling_expectancy))}</b></div></div>`;
        },
      },
      xAxis: {
        type: 'category', data: labels, axisLine: { lineStyle: { color: colors.border } }, axisTick: { show: false },
        axisLabel: { color: colors.quiet, fontSize: 10, hideOverlap: true },
      },
      yAxis: [
        { type: 'value', name: 'R', nameTextStyle: { color: colors.quiet }, axisLabel: { color: colors.quiet, formatter: '{value}R', fontSize: 10 },
          ...(span <= 9 ? { interval: 1, min: Math.floor(Math.min(-1, ...rs)), max: Math.ceil(Math.max(2, ...rs)) } : {}),
          splitLine: { lineStyle: { color: alpha(colors.border, 0.5) } } },
        { type: 'value', name: '胜率', min: 0, max: 100, nameTextStyle: { color: colors.quiet },
          axisLabel: { color: colors.quiet, formatter: '{value}%', fontSize: 10 }, splitLine: { show: false } },
      ],
      dataZoom: data.length > 60 ? [{ type: 'inside', zoomOnMouseWheel: false, moveOnMouseMove: false, moveOnMouseWheel: false, preventDefaultMouseMove: false }, { type: 'slider', height: 16, bottom: 8, borderColor: colors.border,
        fillerColor: alpha(colors.accent, 0.12), textStyle: { color: colors.quiet }, brushSelect: false }] : [],
      series: [
        {
          name: 'Realized R', type: 'bar', barMaxWidth: 14, barCategoryGap: '28%',
          data: rs.map((r, i) => ({
            value: r,
            itemStyle: {
              color: r >= 0 ? colors.positive : colors.negative,
              opacity: focused === null || focused === i ? 0.92 : 0.45,
              borderRadius: r >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3],
            },
          })),
          markLine: { silent: true, symbol: 'none', data: [reference(2, '+2R'), reference(1, '+1R'), reference(0, '0R', true), reference(-1, '−1R')] },
        },
        {
          name: 'F 违纪', type: 'scatter', symbol: 'triangle', symbolSize: 9, z: 5, tooltip: { show: false },
          itemStyle: { color: colors.warning, borderColor: colors.surface, borderWidth: 1 },
          data: data.map((b, i) => b.grade === 'F' ? { value: rs[i] ?? 0, symbolOffset: [0, (rs[i] ?? 0) >= 0 ? -9 : 9], symbolRotate: (rs[i] ?? 0) >= 0 ? 180 : 0 } : '-'),
        },
        {
          name: '滚动 20 单 E[R]', type: 'line', smooth: 0.35, showSymbol: false, yAxisIndex: 0,
          lineStyle: { width: 2, color: colors.warning }, itemStyle: { color: colors.warning },
          data: data.map((b) => num(b.rolling_expectancy)),
        },
        {
          name: '滚动 20 单胜率', type: 'line', smooth: 0.35, showSymbol: false, yAxisIndex: 1,
          lineStyle: { width: 1.6, color: colors.violet, type: [6, 3] }, itemStyle: { color: colors.violet },
          data: data.map((b) => num(b.rolling_win_rate)),
        },
      ],
    };
  }, [colors, data, zen, focused]);

  // Series 0 = R bars, series 1 = the orange F-violation triangles; both identify the same trade.
  const chartRef = useEChart(option, ({ dataIndex, seriesIndex }) => {
    if (seriesIndex !== 0 && seriesIndex !== 1) return;
    const b = data[dataIndex];
    if (!b) return;
    const now = performance.now();
    const previous = lastClick.current;
    if (previous && previous.index === dataIndex && now - previous.at < DOUBLE_CLICK_MS) {
      lastClick.current = null;
      onOpenTrade('journal', b);
      return;
    }
    lastClick.current = { index: dataIndex, at: now };
    setFocused(dataIndex);
  });
  const picked = focused === null ? null : data[focused] ?? null;
  const rTitle = size === 0 ? '全部有效 R 单盈亏比' : `近 ${size} 单盈亏比`;
  const labels: Record<View, string> = { r: rTitle, attr: '区间盈亏归因' };
  // Tabs pattern: one Tab stop, arrows / Home / End move and select.
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = VIEWS.indexOf(view);
    const targets: Record<string, View | undefined> = {
      ArrowRight: VIEWS[(at + 1) % VIEWS.length], ArrowLeft: VIEWS[(at + VIEWS.length - 1) % VIEWS.length], Home: VIEWS[0], End: VIEWS.at(-1),
    };
    const next = targets[event.key];
    if (!next) return;
    event.preventDefault();
    setView(next);
    tabs.current[next]?.focus();
  };

  return (
    <section className="ix-card ix-lastr" aria-labelledby="ix-lastr-title" ref={host}>
      <div className="ix-card-head">
        <div className="ix-lastr-headline">
          <h2 id="ix-lastr-title" className="ix-visually-hidden">{labels[view]}</h2>
          <BarChart3 size={17} aria-hidden="true" />
          <div className="ix-view-tabs" role="tablist" aria-label="底部卡片视图" onKeyDown={onTabKey}>
            {VIEWS.map((v) => <button key={v} ref={(el) => { tabs.current[v] = el; }} type="button" role="tab" id={tabId(v)} aria-controls={panelId(v)}
              aria-selected={view === v} tabIndex={view === v ? 0 : -1} onClick={() => setView(v)}>{labels[v]}</button>)}
          </div>
          {view === 'r'
            ? <InfoTip content={`逐单 Realized R（以 0R 为基准），滚动 20 单期望值与胜率。${asOf ? `截至 ${asOf}` : '全部区间'}。单击柱子 / 三角看摘要，双击直达当日复盘。`} />
            : <InfoTip content={`${attribution.caption} · 按当前品种与多空筛选分组，净盈亏从高到低排列；形态为多值，同一笔可计入多个形态。行底细条为相对最大组的金额占比，n < 5 为小样本置灰。点任一行到交易历史看明细。`} />}
        </div>
        {view === 'r'
          ? <Segmented<RWindow> label="样本窗口" value={size} onChange={onWindow} size="sm" options={[
            { value: 50, label: '近 50 单' }, { value: 100, label: '近 100 单' }, { value: 0, label: '全部有效 R 单' }]} />
          : <Segmented<AttributionDimension> label="归因维度" value={dimension} onChange={setDimension} size="sm" options={attributionOptions} />}
      </div>
      {view === 'attr' && <AttributionPanel id={panelId('attr')} labelledBy={tabId('attr')} query={attribution.query} dimension={dimension} zen={zen} onDrill={attribution.onDrill} />}
      {/* The R view stays mounted (hidden) so its chart instance survives a round trip through the attribution view. */}
      <div id={panelId('r')} role="tabpanel" aria-labelledby={tabId('r')} hidden={view !== 'r'}>
      {data.length > 0 && <dl className="ix-rstats">
        <div><dt>样本</dt><dd>{data.length} 单</dd></div>
        <div><dt>合计</dt><dd className={toneClass(stats.total)}>{fmtR(stats.total)}</dd></div>
        <div><dt>胜率</dt><dd>{fmtPct(stats.winRate)} <small>{stats.wins}胜/{stats.losses}负{stats.breakeven > 0 ? `/${stats.breakeven}平` : ''}</small></dd></div>
        <div><dt>平均</dt><dd className={toneClass(stats.avg)}>{fmtR(stats.avg)}</dd></div>
        <div><dt>最大盈</dt><dd className="ix-positive">{fmtR(stats.best)}</dd></div>
        <div><dt>最大亏</dt><dd className="ix-negative">{fmtR(stats.worst)}</dd></div>
        <div><dt>F 违纪</dt><dd className={stats.fCount ? 'ix-negative' : ''}>{stats.fCount} 单 <span className="ix-f-mark" aria-hidden="true"><Triangle size={11} fill="currentColor" strokeWidth={0} /></span></dd></div>
      </dl>}
      {error && <ErrorBanner message={`近 R 统计读取失败：${error}`} onRetry={onRetry} />}
      {picked && focused !== null && <div className="ix-lastr-pick">
        <p className="ix-lastr-pick-info">
          <span className="ix-lastr-pick-no">第 {focused + 1} 单</span>
          <b>{picked.symbol}</b>
          <span>{picked.trading_day} {weekdayLabel(picked.trading_day)}</span>
          <GradeBadge grade={picked.grade} size="sm" />
          <span>R <b className={toneClass(picked.realized_r)}>{fmtR(picked.realized_r)}</b></span>
          <span>净盈亏 <b className={toneClass(picked.net_pnl)}>{fmtMoney(picked.net_pnl, zen)}</b></span>
        </p>
        <div className="ix-lastr-pick-actions">
          <button type="button" className="ix-btn ix-btn-sm" onClick={() => onOpenTrade('journal', picked)}>去当日复盘定位<ArrowUpRight size={13} aria-hidden="true" /></button>
          <button type="button" className="ix-btn ix-btn-sm" onClick={() => onOpenTrade('history', picked)}>在交易历史展开<ArrowUpRight size={13} aria-hidden="true" /></button>
          <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" aria-label="取消选中" title="取消选中" onClick={() => setFocused(null)}><X size={14} aria-hidden="true" /></button>
        </div>
      </div>}
      {loading && !bars && <Loading />}
      <div className="ix-echart-wrap">
        <div className={`ix-echart ix-echart-lg${loading && bars ? ' ix-busy' : ''}`} ref={chartRef} role="img"
          aria-label={`近 ${data.length} 单盈亏比柱状图，合计 ${fmtR(stats.total)}，胜率 ${fmtPct(stats.winRate)}`} />
        {!loading && data.length === 0 && !error && <Empty title="暂无有效 R 样本">录单时填写初始止损价，或开启「手填 R」，即可在这里看到逐单盈亏比分布。</Empty>}
      </div>
      </div>
    </section>
  );
}
