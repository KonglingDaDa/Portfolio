import { useEffect, useMemo, useRef, useState } from 'react';
import { AreaSeries, HistogramSeries, LineSeries, LineStyle, createChart, createSeriesMarkers } from 'lightweight-charts';
import type { IChartApi, ISeriesMarkersPluginApi, MouseEventParams, SeriesMarker, Time, UTCTimestamp } from 'lightweight-charts';
import { Activity, ArrowUpRight, X } from 'lucide-react';
import type { DailyPnLPoint, EquityPoint, Theme, Unit } from '../../contracts/types';
import type { TradeRef, TradeTarget } from './index';
import { parseDec, sub, toFixed } from './shared/decimal';
import { fmtUnit, num, tone, toneClass, weekdayLabel } from './shared/format';
import { alpha, useThemeColors } from './shared/hooks';
import type { ChartColors } from './shared/hooks';
import { Empty, Segmented } from './shared/ui';

import { InfoTip } from '../../components/ui/InfoTip';

type Mode = 'cumulative' | 'trade' | 'daily';
type Axis = 'index' | 'date';

interface Props {
  equity: EquityPoint[]; daily: DailyPnLPoint[]; unit: Unit; zen: boolean; theme: Theme; caption: string;
  onOpenTrade: (target: TradeTarget, trade: TradeRef) => void;
  onOpenDay: (day: string) => void;
  onOpenDayHistory: (day: string) => void;
  /** Trading days to spotlight (the calendar's F violation days); null when nothing is spotlit. */
  highlightDays: ReadonlySet<string> | null;
}

interface Hover { x: number; y: number; title: string; rows: [string, string, string?][] }
/** A clicked sample pinned as an actionable card (sample index in the current mode's series), placed inside the chart. */
interface Pin { mode: Mode; index: number; x: number; y: number; left: number; top: number }

const t = (i: number) => (i + 1) as UTCTimestamp; // SAFETY: lightweight-charts needs ascending numeric time; index+1 keeps one slot per sample.
const idx = (time: Time) => (typeof time === 'number' ? time - 1 : -1);
const PIN_WIDTH = 248;
/** Above this many samples the per-trade excluded dots turn into noise; spotlight dots are always drawn. */
const MARKER_LIMIT = 400;

/**
 * Markers of the current mode, in time order: spotlit F-day samples as large amber dots (they replace the small
 * violet "excluded" dot, since every F trade is excluded), otherwise the violet dots on the cumulative curve.
 */
function buildMarkers(mode: Mode, equity: EquityPoint[], daily: DailyPnLPoint[], colors: ChartColors, days: ReadonlySet<string> | null): SeriesMarker<Time>[] {
  const spot = (i: number, value: string): SeriesMarker<Time> => mode === 'cumulative'
    ? { time: t(i), position: 'inBar', shape: 'circle', color: colors.heroWarning, size: 1.35 }
    : { time: t(i), position: tone(value) === 'negative' ? 'belowBar' : 'aboveBar', shape: 'circle', color: colors.heroWarning, size: 0.9 };
  if (mode === 'daily') return days ? daily.flatMap((d, i) => days.has(d.trading_day) ? [spot(i, d.value)] : []) : [];
  return equity.flatMap((p, i) => {
    if (days?.has(p.trading_day)) return [spot(i, p.trade_value)];
    if (mode === 'cumulative' && p.excluded && equity.length <= MARKER_LIMIT) {
      return [{ time: t(i), position: 'inBar' as const, shape: 'circle' as const, color: colors.violet, size: 0.4 }];
    }
    return [];
  });
}

export function EquityCard({ equity, daily, unit, zen, theme, caption, onOpenTrade, onOpenDay, onOpenDayHistory, highlightDays }: Props) {
  const [mode, setMode] = useState<Mode>('cumulative');
  const [axis, setAxis] = useState<Axis>('index');
  const [hover, setHover] = useState<Hover | null>(null);
  const [pin, setPin] = useState<Pin | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const colors = useThemeColors(host, theme);
  const hidden = zen && unit === '$';
  // The spotlight only repaints markers; it never rebuilds the chart.
  const markers = useRef<{ api: ISeriesMarkersPluginApi<Time>; build: (days: ReadonlySet<string> | null) => SeriesMarker<Time>[] } | null>(null);
  const spotlight = useRef(highlightDays);
  spotlight.current = highlightDays;

  const summary = useMemo(() => {
    const last = equity.at(-1);
    if (!last) return null;
    const a = parseDec(last.actual), f = parseDec(last.filtered);
    const diff = a && f ? toFixed(sub(f, a), 6) : null;
    return { filtered: last.filtered, diff, gain: tone(diff) === 'positive', excluded: equity.filter((p) => p.excluded).length };
  }, [equity]);

  useEffect(() => {
    const element = host.current;
    if (!element || !colors) return;
    const empty = mode === 'daily' ? daily.length === 0 : equity.length === 0;
    if (empty) return;
    const labels = mode === 'daily' ? daily.map((d) => d.trading_day.slice(5))
      : equity.map((p, i) => axis === 'date' ? p.trading_day.slice(5) : `#${i + 1}`);
    const label = (time: Time) => labels[idx(time)] ?? '';
    const priceFormatter = (v: number) => hidden ? '••••' : unit === 'R' ? `${v.toFixed(1)}R`
      : `${v < 0 ? '−' : ''}$${Math.abs(v) >= 1000 ? `${(Math.abs(v) / 1000).toFixed(1)}k` : Math.abs(v).toFixed(0)}`;

    const chart: IChartApi = createChart(element, {
      width: element.clientWidth, height: element.clientHeight,
      layout: { background: { color: 'transparent' }, textColor: colors.muted, fontSize: 11, attributionLogo: false, panes: { separatorColor: colors.border, enableResize: false } },
      grid: { vertLines: { color: alpha(colors.border, 0.35) }, horzLines: { color: alpha(colors.border, 0.6) } },
      rightPriceScale: { visible: !hidden, borderColor: colors.border, scaleMargins: { top: 0.08, bottom: 0.06 } },
      timeScale: { borderColor: colors.border, tickMarkFormatter: (time: Time) => label(time), fixLeftEdge: true, fixRightEdge: true, rightOffset: 2 },
      localization: { timeFormatter: (time: Time) => label(time), priceFormatter },
      crosshair: { horzLine: { labelVisible: !hidden, color: colors.quiet }, vertLine: { color: colors.quiet, labelBackgroundColor: colors.raised } },
      handleScale: { axisPressedMouseMove: false },
      handleScroll: { vertTouchDrag: false },
    });

    const common = { priceLineVisible: false, lastValueVisible: !hidden };
    if (mode === 'cumulative') {
      // Hero card: the realised curve is a matrix-green area fading into the obsidian ground.
      const actual = chart.addSeries(AreaSeries, {
        ...common, lineColor: colors.positive, lineWidth: 2, topColor: alpha(colors.positive, 0.34), bottomColor: alpha(colors.positive, 0.01), title: '',
      });
      const filtered = chart.addSeries(LineSeries, { ...common, color: colors.violet, lineWidth: 2, lineStyle: LineStyle.Dashed });
      actual.setData(equity.map((p, i) => ({ time: t(i), value: num(p.actual) ?? 0 })));
      filtered.setData(equity.map((p, i) => ({ time: t(i), value: num(p.filtered) ?? 0 })));
      const build = (days: ReadonlySet<string> | null) => buildMarkers('cumulative', equity, daily, colors, days);
      markers.current = { api: createSeriesMarkers(actual, build(spotlight.current)), build };
      const drawdown = chart.addSeries(AreaSeries, {
        ...common, lineColor: colors.negative, lineWidth: 1, topColor: alpha(colors.negative, 0.12), bottomColor: alpha(colors.negative, 0.42),
        invertFilledArea: true,
      }, 1);
      drawdown.setData(equity.map((p, i) => ({ time: t(i), value: num(p.drawdown) ?? 0 })));
      chart.panes()[0]?.setStretchFactor(0.72);
      chart.panes()[1]?.setStretchFactor(0.28);
    } else {
      const bars = chart.addSeries(HistogramSeries, { ...common, base: 0 });
      const values = mode === 'trade' ? equity.map((p) => p.trade_value) : daily.map((d) => d.value);
      bars.setData(values.map((v, i) => {
        const n = num(v) ?? 0;
        return { time: t(i), value: n, color: n >= 0 ? alpha(colors.positive, 0.85) : alpha(colors.negative, 0.85) };
      }));
      const barMode = mode;
      const build = (days: ReadonlySet<string> | null) => buildMarkers(barMode, equity, daily, colors, days);
      markers.current = { api: createSeriesMarkers(bars, build(spotlight.current)), build };
    }
    chart.timeScale().fitContent();
    // Fit the whole sample after the responsive grid changes width; keeping old bar spacing clips recent trades.
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      chart.resize(entry.contentRect.width, entry.contentRect.height);
      chart.timeScale().fitContent();
      setHover(null);
      setPin(null);
    });
    observer.observe(element);

    const onMove = (param: MouseEventParams<Time>) => {
      if (!param.time || !param.point) { setHover(null); return; }
      const i = idx(param.time);
      const f = (v: string) => fmtUnit(v, unit, zen);
      if (mode === 'daily') {
        const d = daily[i];
        if (!d) { setHover(null); return; }
        setHover({ x: param.point.x, y: param.point.y, title: `${d.trading_day} · ${d.trade_count} 笔`, rows: [
          ['当日', f(d.value), toneClass(d.value)], ['剔除 F & Scalp', f(d.filtered), toneClass(d.filtered)]] });
        return;
      }
      const p = equity[i];
      if (!p) { setHover(null); return; }
      setHover({ x: param.point.x, y: param.point.y, title: `第 ${i + 1} 笔 · ${p.trading_day}${p.excluded ? ' · 已剔除' : ''}`, rows: [
        ['本笔', f(p.trade_value), toneClass(p.trade_value)], ['累计', f(p.actual), toneClass(p.actual)],
        ['剔除后', f(p.filtered), toneClass(p.filtered)], ['回撤', f(p.drawdown), 'ix-negative']] });
    };
    chart.subscribeCrosshairMove(onMove);
    // Click pins the sample as an actionable card; clicking empty chart space unpins.
    const onClick = (param: MouseEventParams<Time>) => {
      const i = param.time ? idx(param.time) : -1;
      const exists = mode === 'daily' ? Boolean(daily[i]) : Boolean(equity[i]);
      if (!param.point || !exists) { setPin(null); return; }
      const { x, y } = param.point;
      // Beside the point; flips to its left when the card would overflow, so it never covers the dot.
      const right = x + 14 + PIN_WIDTH <= element.clientWidth - 4;
      setPin({
        mode, index: i, x, y,
        left: Math.max(4, right ? x + 14 : x - 14 - PIN_WIDTH),
        top: Math.max(4, Math.min(y - 24, element.clientHeight - 170)),
      });
    };
    chart.subscribeClick(onClick);
    return () => {
      observer.disconnect();
      chart.unsubscribeCrosshairMove(onMove);
      chart.unsubscribeClick(onClick);
      markers.current = null;
      chart.remove();
      setHover(null);
      setPin(null);
    };
  }, [colors, mode, axis, equity, daily, unit, zen, hidden]);

  useEffect(() => {
    const m = markers.current;
    m?.api.setMarkers(m.build(highlightDays));
  }, [highlightDays]);

  useEffect(() => {
    if (!pin) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setPin(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pin]);

  const isEmpty = mode === 'daily' ? daily.length === 0 : equity.length === 0;
  return (
    <section className="ix-card ix-equity hero-scope" aria-labelledby="ix-equity-title">
      <div className="ix-card-head">
        <div>
          <h2 id="ix-equity-title"><Activity size={17} aria-hidden="true" />收益曲线<InfoTip content={`${caption} · 按平仓顺序 · ${unit === 'R' ? '仅含有效 R 单' : '美元净额'}。下方红色面积为水下回撤（距历史峰值的回落）；紫色圆点为被剔除的 F 级 / Scalp 交易。单击曲线或柱子钉住详情，可直达交易历史或当日复盘。`} /></h2>
        </div>
        <div className="ix-card-tools">
          <Segmented<Mode> label="曲线类型" value={mode} onChange={setMode} size="sm" options={[
            { value: 'cumulative', label: '累计收益' }, { value: 'trade', label: '每笔盈亏' }, { value: 'daily', label: '每日盈亏' }]} />
          {mode !== 'daily' && <Segmented<Axis> label="横轴" value={axis} onChange={setAxis} size="sm" options={[
            { value: 'index', label: '按笔数' }, { value: 'date', label: '按日期' }]} />}
        </div>
      </div>
      {summary && mode === 'cumulative' && <div className="ix-legend" role="group" aria-label="曲线图例">
        <span className="ix-legend-item"><i className="ix-swatch ix-swatch-solid" aria-hidden="true" />实际累计</span>
        <span className="ix-legend-item ix-legend-violet"><i className="ix-swatch ix-swatch-dash" aria-hidden="true" />剔除 F 级 &amp; Scalp
          <em>({summary.excluded} 笔 → <b className={toneClass(summary.filtered)}>{fmtUnit(summary.filtered, unit, zen)}</b>)</em></span>
        {summary.diff && (summary.gain
          ? <span className="ix-diff is-gain" title="剔除 F 级与 Scalp 交易后的累计减去实际累计：守纪本可多赚的部分">守纪可多赚 {fmtUnit(summary.diff, unit, zen)}</span>
          : <span className={`ix-diff ${toneClass(summary.diff)}`} title="剔除后累计减去实际累计">差额 {fmtUnit(summary.diff, unit, zen)}</span>)}
      </div>}
      <div className="ix-chart-host" ref={host}>
        {isEmpty && <Empty art title="暂无可绘制的交易序列">{unit === 'R' ? '当前筛选下没有有效 R 单；可切换到 $ 或补填初始止损。' : '当前筛选下还没有已平仓交易。'}</Empty>}
        {hover && !pin && <div className="ix-tip" style={{ insetInlineStart: Math.min(hover.x + 14, (host.current?.clientWidth ?? 400) - 190), insetBlockStart: Math.max(hover.y - 40, 4) }} aria-hidden="true">
          <strong>{hover.title}</strong>
          {hover.rows.map(([k, v, cls]) => <span key={k}><em>{k}</em><b className={cls}>{v}</b></span>)}
        </div>}
        {pin && <span className="ix-pin-dot" style={{ insetInlineStart: pin.x, insetBlockStart: pin.y }} aria-hidden="true" />}
        {pin && <PinCard pin={pin} equity={equity} daily={daily} unit={unit} zen={zen} onClose={() => setPin(null)}
          onOpenTrade={onOpenTrade} onOpenDay={onOpenDay} onOpenDayHistory={onOpenDayHistory} />}
      </div>
    </section>
  );
}

interface PinProps {
  pin: Pin;
  equity: EquityPoint[]; daily: DailyPnLPoint[]; unit: Unit; zen: boolean; onClose: () => void;
  onOpenTrade: (target: TradeTarget, trade: TradeRef) => void; onOpenDay: (day: string) => void; onOpenDayHistory: (day: string) => void;
}

/** The pinned sample: its figures (privacy-masked by fmtUnit) and the two drill-down links. */
function PinCard({ pin, equity, daily, unit, zen, onClose, onOpenTrade, onOpenDay, onOpenDayHistory }: PinProps) {
  const f = (v: string) => fmtUnit(v, unit, zen);
  const style = { insetInlineStart: pin.left, insetBlockStart: pin.top };
  const close = <button type="button" className="ix-pin-close" aria-label="关闭详情" title="关闭（Esc）" onClick={onClose}><X size={14} aria-hidden="true" /></button>;
  if (pin.mode === 'daily') {
    const d = daily[pin.index];
    if (!d) return null;
    return <section className="ix-pin" style={style} aria-label={`${d.trading_day} 当日汇总`}>
      <header><strong>{d.trading_day} {weekdayLabel(d.trading_day)} · {d.trade_count} 笔</strong>{close}</header>
      <dl>
        <div><dt>当日</dt><dd className={toneClass(d.value)}>{f(d.value)}</dd></div>
        <div><dt>剔除 F &amp; Scalp</dt><dd className={toneClass(d.filtered)}>{f(d.filtered)}</dd></div>
      </dl>
      <div className="ix-pin-actions">
        <button type="button" className="ix-btn ix-btn-sm" onClick={() => onOpenDay(d.trading_day)}>当日深度复盘<ArrowUpRight size={13} aria-hidden="true" /></button>
        <button type="button" className="ix-btn ix-btn-sm" onClick={() => onOpenDayHistory(d.trading_day)}>当日交易流水<ArrowUpRight size={13} aria-hidden="true" /></button>
      </div>
    </section>;
  }
  const p = equity[pin.index];
  if (!p) return null;
  return <section className="ix-pin" style={style} aria-label={`第 ${pin.index + 1} 笔详情`}>
    <header><strong>第 #{pin.index + 1} 笔 · {p.trading_day} {weekdayLabel(p.trading_day)}</strong>{p.excluded && <span className="ix-pin-tag">已剔除</span>}{close}</header>
    <dl>
      <div><dt>单笔盈亏</dt><dd className={toneClass(p.trade_value)}>{f(p.trade_value)}</dd></div>
      <div><dt>累计净值</dt><dd className={toneClass(p.actual)}>{f(p.actual)}</dd></div>
      <div><dt>回撤</dt><dd className="ix-negative">{f(p.drawdown)}</dd></div>
    </dl>
    <div className="ix-pin-actions">
      <button type="button" className="ix-btn ix-btn-sm" onClick={() => onOpenTrade('history', p)}>在交易历史展开<ArrowUpRight size={13} aria-hidden="true" /></button>
      <button type="button" className="ix-btn ix-btn-sm" onClick={() => onOpenTrade('journal', p)}>去当日复盘定位<ArrowUpRight size={13} aria-hidden="true" /></button>
    </div>
  </section>;
}
