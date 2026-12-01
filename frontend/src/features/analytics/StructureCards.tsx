import { InfoTip } from '../../components/ui/InfoTip';
import { useMemo, useRef } from 'react';
import { Clock3, Hourglass } from 'lucide-react';
import type { AnalyticsDimension, DimensionBreakdown, DimensionBucket, Theme } from '../../contracts/types';
import { useEChart } from '../statistics/shared/echarts';
import type { ChartOption } from '../statistics/shared/echarts';
import { fmtPct, fmtUnit, fmtUnitCompact, num } from '../statistics/shared/format';
import { alpha, escapeHTML, useThemeColors } from '../statistics/shared/hooks';
import type { ChartColors } from '../statistics/shared/hooks';
import { bucketLabel, decodeLabelKey } from '../statistics/shared/labels';
import { Empty, ErrorBanner, Loading } from '../statistics/shared/ui';

interface Series { data: DimensionBreakdown | null; loading: boolean; error: string | null; reload: () => void }

/** Compact axis label: holding buckets keep their key ("<5m"), sessions keep their first word ("开盘"). */
const shortLabel = (dimension: AnalyticsDimension, key: string) =>
  dimension === 'HOLD_DURATION' ? decodeLabelKey(key) : bucketLabel(dimension, key).replace(/\s.*$/, '');

function buildOption(colors: ChartColors, buckets: readonly DimensionBucket[], dimension: AnalyticsDimension, line: 'win' | 'exp', zen: boolean, unit: '$' | 'R'): ChartOption {
  const hideMoney = zen && unit === '$';
  const lineName = line === 'win' ? '胜率' : '期望值 / 笔';
  const labels = buckets.map((b) => shortLabel(dimension, b.key));
  return {
    animationDuration: 320,
    grid: { left: 52, right: 52, top: 30, bottom: 34 },
    legend: { top: 0, right: 0, itemWidth: 12, itemHeight: 8, textStyle: { color: colors.muted, fontSize: 11 }, data: ['净盈亏', lineName] },
    tooltip: {
      trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, backgroundColor: colors.heroBg, borderColor: colors.border, textStyle: { color: colors.heroText, fontSize: 12 },
      formatter: (params: unknown) => {
        const first = Array.isArray(params) ? params[0] as unknown : params;
        const i = typeof first === 'object' && first !== null && 'dataIndex' in first && typeof first.dataIndex === 'number' ? first.dataIndex : -1;
        const b = buckets[i];
        if (!b) return '';
        return `<div style="line-height:1.6"><b>${escapeHTML(bucketLabel(dimension, b.key))}</b>
          <div>净盈亏 <b style="float:right;margin-left:14px">${escapeHTML(fmtUnit(b.net_pnl, unit, zen))}</b></div>
          <div>胜率 <b style="float:right;margin-left:14px">${escapeHTML(fmtPct(b.win_rate))}（${b.wins}胜/${b.losses}负）</b></div>
          <div>期望值 / 笔 <b style="float:right;margin-left:14px">${escapeHTML(fmtUnit(b.expectancy, unit, zen))}</b></div>
          <div>笔数 <b style="float:right;margin-left:14px">${b.trade_count}</b></div>
          <div style="color:${colors.heroMuted}">点击查看这些交易</div></div>`;
      },
    },
    xAxis: { type: 'category', data: labels, axisLabel: { color: colors.muted, fontSize: 11 }, axisLine: { lineStyle: { color: colors.border } }, axisTick: { show: false } },
    yAxis: [
      { type: 'value', axisLabel: { show: !hideMoney, color: colors.quiet, fontSize: 10, formatter: (v: number) => fmtUnitCompact(String(v), unit, zen).replace('+', '') }, splitLine: { lineStyle: { color: alpha(colors.border, 0.5) } } },
      { type: 'value', axisLabel: { show: line === 'win' || !hideMoney, color: colors.quiet, fontSize: 10, formatter: (v: number) => line === 'win' ? `${v}%` : fmtUnitCompact(String(v), unit, zen).replace('+', '') },
        splitLine: { show: false }, ...(line === 'win' ? { min: 0, max: 100 } : {}) },
    ],
    series: [
      { name: '净盈亏', type: 'bar', barMaxWidth: 38, cursor: 'pointer',
        data: buckets.map((b) => { const v = num(b.net_pnl) ?? 0; return { value: v, itemStyle: { color: v >= 0 ? colors.positive : colors.negative, borderRadius: v >= 0 ? [5, 5, 0, 0] : [0, 0, 5, 5] } }; }) },
      { name: lineName, type: 'line', yAxisIndex: 1, smooth: false, symbol: 'circle', symbolSize: 7, cursor: 'pointer',
        lineStyle: { color: colors.accent, width: 2 }, itemStyle: { color: colors.accent },
        data: buckets.map((b) => num(line === 'win' ? b.win_rate : b.expectancy)) },
    ],
  };
}

function StructureChart({ id, title, sub, icon, series, dimension, line, theme, zen, onPick }: {
  id: string; title: string; sub: string; icon: typeof Clock3; series: Series; dimension: AnalyticsDimension; line: 'win' | 'exp';
  theme: Theme; zen: boolean; onPick: (bucket: DimensionBucket) => void;
}) {
  const host = useRef<HTMLElement>(null);
  const colors = useThemeColors(host, theme);
  const buckets = useMemo(() => series.data?.buckets ?? [], [series.data]);
  const unit = series.data?.unit ?? '$';
  const option = useMemo(() => (colors && buckets.length ? buildOption(colors, buckets, dimension, line, zen, unit) : null), [colors, buckets, dimension, line, zen, unit]);
  const ref = useEChart(option, ({ dataIndex }) => { const b = buckets[dataIndex]; if (b) onPick(b); });
  const Icon = icon;
  const best = [...buckets].sort((a, b) => (num(b.net_pnl) ?? 0) - (num(a.net_pnl) ?? 0));
  const top = best[0], bottom = best.length > 1 ? best.at(-1) : undefined;
  return (
    <section className="ix-card an-card" aria-labelledby={id} ref={host}>
      <div className="ix-card-head">
        <div>
          <h2 id={id}><span className="an-layer">L3</span><Icon size={17} aria-hidden="true" />{title}<InfoTip content={<>{sub}{top && bottom && top !== bottom && <>。最强 {bucketLabel(dimension, top.key)} {fmtUnit(top.net_pnl, unit, zen)}；最弱 {bucketLabel(dimension, bottom.key)} {fmtUnit(bottom.net_pnl, unit, zen)}。</>}</>} /></h2>
        </div>
      </div>
      {series.error && <ErrorBanner message={`${title}读取失败：${series.error}`} onRetry={series.reload} />}
      {series.loading && !series.data && <Loading />}
      <div className={`ix-echart-wrap${series.loading ? ' ix-busy' : ''}`}>
        <div className="ix-echart an-echart" ref={ref} role="img" aria-label={`${title}柱状图，${buckets.length} 组；下方列表可逐组打开交易`} />
        {!series.loading && buckets.length === 0 && !series.error && <Empty title="暂无样本" art />}
      </div>
      {buckets.length > 0 && <ul className="an-chart-keys" aria-label={`${title}分组`}>
        {buckets.map((b) => <li key={b.key}><button type="button" className="ix-drill" onClick={() => onPick(b)}
          title={`${bucketLabel(dimension, b.key)}：${b.trade_count} 笔`}>{shortLabel(dimension, b.key)} · {b.trade_count} 笔</button></li>)}
      </ul>}
    </section>
  );
}

/** Layer 3: New York session and holding-time structure, side by side; every bar drills into #history. */
export function StructureCards({ sessions, holds, theme, zen, onPick }: {
  sessions: Series; holds: Series; theme: Theme; zen: boolean; onPick: (dimension: AnalyticsDimension, bucket: DimensionBucket) => void;
}) {
  return (
    <div className="an-pair">
      <StructureChart id="an-session-title" title="美东时段表现" sub="开盘 / 午盘 / 尾盘 / 盘外 · 柱 = 净盈亏，线 = 胜率" icon={Clock3}
        series={sessions} dimension="SESSION" line="win" theme={theme} zen={zen} onPick={(b) => onPick('SESSION', b)} />
      <StructureChart id="an-hold-title" title="持仓时长分布" sub="< 5 分钟 ~ 60 分钟以上 · 柱 = 净盈亏，线 = 每笔期望值" icon={Hourglass}
        series={holds} dimension="HOLD_DURATION" line="exp" theme={theme} zen={zen} onPick={(b) => onPick('HOLD_DURATION', b)} />
    </div>
  );
}
