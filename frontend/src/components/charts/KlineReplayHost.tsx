import { useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries, CrosshairMode, HistogramSeries, LineSeries, LineStyle, PriceScaleMode, TickMarkType, createChart, createSeriesMarkers,
} from 'lightweight-charts';
import type { IChartApi, IPriceLine, ISeriesApi, ISeriesMarkersPluginApi, MouseEventParams, SeriesMarker, Time, UTCTimestamp } from 'lightweight-charts';
import { alphaHex, useTheme } from '../../features/stocks/charts';
import type { KlineInterval } from '../../contracts/types';
import { MASK, barTimeLabel, chartPriceFormatter } from './klineReplayModel';
import type { CandlePoint, LineTone, ReplayMarker, ReplayPriceLine, ValuePoint, VolumePoint } from './klineReplayModel';

// lightweight-charts host behind the lazy KlineReplayCard (the engine loads with the first replay chart).
// Zen mode: the price scale switches to percentage mode, and every price formatter, axis label and
// crosshair label prints the mask, so no absolute price reaches the canvas.

export interface KlineReplayHostProps {
  candles: CandlePoint[];
  volume: VolumePoint[];
  ema: ValuePoint[] | null;
  markers: ReplayMarker[];
  lines: ReplayPriceLine[];
  interval: KlineInterval;
  places: number;
  zen: boolean;
  /** Visible range to focus (unix seconds); a new `key` re-applies it. Null fits all bars. */
  focus: { key: string; from: number; to: number } | null;
  label: string;
  onHover: (time: number | null) => void;
  onPickTrade?: (tradeId: string) => void;
}

interface Tokens {
  text: string; muted: string; quiet: string; border: string; raised: string; font: string;
  positive: string; negative: string; accent: string; warning: string; violet: string;
}

function readTokens(element: Element): Tokens {
  const css = getComputedStyle(element);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    text: v('--text', '#888888'), muted: v('--muted', '#888888'), quiet: v('--quiet', '#888888'), border: v('--border', '#444444'),
    raised: v('--raised', '#333333'), font: v('--font-mono', 'monospace'), positive: v('--positive', '#1ed760'),
    negative: v('--negative', '#f2645a'), accent: v('--accent', '#6e82ff'), warning: v('--warning', '#e8b65a'), violet: v('--violet', '#8b9bff'),
  };
}

function toneColor(tone: LineTone, t: Tokens): string {
  switch (tone) {
    case 'entry': return t.accent;
    case 'exit': return t.text;
    case 'stop': return t.negative;
    case 'target': return t.positive;
    case 'excursion': return t.violet;
    default: return t.muted;
  }
}

const etClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const etDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit' });
const pctLabel = (value: number) => {
  const sign = value > 0 ? '+' : '';
  return `${value < 0 ? '−' : sign}${Math.abs(value).toFixed(2)}%`;
};
const secondsOf = (time: Time) => (typeof time === 'number' ? time : null);
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Bars are UTC seconds; the axis reads in New York wall-clock time like the rest of the journal. */
function tickLabel(time: Time, type: TickMarkType): string | null {
  const unix = secondsOf(time);
  if (unix === null) return null;
  const date = new Date(unix * 1000);
  return type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds ? etClock.format(date) : etDate.format(date);
}

interface Built {
  chart: IChartApi;
  candles: ISeriesApi<'Candlestick'>;
  volume: ISeriesApi<'Histogram'>;
  ema: ISeriesApi<'Line'>;
  markers: ISeriesMarkersPluginApi<Time>;
  lines: IPriceLine[];
  tokens: Tokens;
}

export default function KlineReplayHost(props: KlineReplayHostProps) {
  const { candles, volume, ema, markers, lines, interval, places, zen, focus, label } = props;
  const host = useRef<HTMLDivElement>(null);
  const theme = useTheme();
  const [built, setBuilt] = useState<Built | null>(null);
  const callbacks = useRef({ onHover: props.onHover, onPickTrade: props.onPickTrade });
  callbacks.current = { onHover: props.onHover, onPickTrade: props.onPickTrade };
  const markerTrades = useRef(new Map<string, string>());
  /** Focus key already applied to the current chart + data, so data refreshes don't re-zoom. */
  const fitted = useRef<string | null>(null);

  // The chart object depends only on theme, privacy and axis formatting; the data effects below feed it.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const tokens = readTokens(element);
    const price = chartPriceFormatter(zen, places);
    const chart = createChart(element, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, textColor: tokens.quiet, fontSize: 11, fontFamily: tokens.font, attributionLogo: false },
      grid: { vertLines: { color: alphaHex(tokens.border, 0.28) }, horzLines: { color: alphaHex(tokens.border, 0.55) } },
      rightPriceScale: {
        borderColor: tokens.border, scaleMargins: { top: 0.08, bottom: 0.24 },
        // Zen: the axis shows % change from the first visible bar, never an absolute price.
        mode: zen ? PriceScaleMode.Percentage : PriceScaleMode.Normal,
      },
      timeScale: {
        borderColor: tokens.border, timeVisible: interval !== '1d', secondsVisible: false, rightOffset: 4, minBarSpacing: 0.8,
        tickMarkFormatter: (time: Time, type: TickMarkType) => tickLabel(time, type),
      },
      localization: {
        locale: 'zh-CN', priceFormatter: price, percentageFormatter: pctLabel,
        timeFormatter: (time: Time) => { const unix = secondsOf(time); return unix === null ? '' : barTimeLabel(unix, interval); },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        horzLine: { color: alphaHex(tokens.quiet, 0.6), labelBackgroundColor: tokens.raised, labelVisible: !zen },
        vertLine: { color: alphaHex(tokens.quiet, 0.6), labelBackgroundColor: tokens.raised },
      },
      handleScroll: { vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: { time: true, price: !zen } },
    });
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: tokens.positive, downColor: tokens.negative, borderUpColor: tokens.positive, borderDownColor: tokens.negative,
      wickUpColor: tokens.positive, wickDownColor: tokens.negative, priceLineVisible: false, lastValueVisible: !zen,
      priceFormat: { type: 'custom', formatter: price, minMove: 1 / 10 ** places },
    });
    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceScaleId: 'kline-volume', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false,
    });
    chart.priceScale('kline-volume').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, visible: false });
    const emaSeries = chart.addSeries(LineSeries, {
      color: tokens.warning, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
      priceFormat: { type: 'custom', formatter: price, minMove: 1 / 10 ** places },
    });
    const markerApi = createSeriesMarkers(candleSeries, []);

    const onMove = (param: MouseEventParams<Time>) => {
      const unix = param.point && param.time !== undefined ? secondsOf(param.time) : null;
      callbacks.current.onHover(unix);
    };
    const onClick = (param: MouseEventParams<Time>) => {
      const id = typeof param.hoveredObjectId === 'string' ? param.hoveredObjectId : null;
      const tradeId = id ? markerTrades.current.get(id) : undefined;
      if (tradeId) callbacks.current.onPickTrade?.(tradeId);
    };
    const onDouble = () => chart.timeScale().fitContent();
    chart.subscribeCrosshairMove(onMove);
    chart.subscribeClick(onClick);
    chart.subscribeDblClick(onDouble);
    setBuilt({ chart, candles: candleSeries, volume: volumeSeries, ema: emaSeries, markers: markerApi, lines: [], tokens });
    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      chart.unsubscribeClick(onClick);
      chart.unsubscribeDblClick(onDouble);
      chart.remove();
      setBuilt(null);
      callbacks.current.onHover(null);
    };
  }, [theme, zen, places, interval]);

  // Series data. A new data set (or a rebuilt chart) fits the content unless a focus range takes over.
  useEffect(() => {
    if (!built) return;
    const t = (time: number) => time as UTCTimestamp; // SAFETY: bars are UTC unix seconds from the backend.
    built.candles.setData(candles.map((c) => ({ ...c, time: t(c.time) })));
    built.volume.setData(volume.map((v) => ({
      time: t(v.time), value: v.value, color: alphaHex(v.up ? built.tokens.positive : built.tokens.negative, 0.32),
    })));
    built.ema.setData((ema ?? []).map((p) => ({ time: t(p.time), value: p.value })));
    built.ema.applyOptions({ visible: ema !== null });
    fitted.current = null;
    if (!focus) built.chart.timeScale().fitContent();
  }, [built, candles, volume, ema]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!built) return;
    const { positive, negative } = built.tokens;
    markerTrades.current = new Map(markers.map((m) => [m.id, m.tradeId]));
    const list: SeriesMarker<Time>[] = markers.map((m) => {
      const base = m.side === 'buy' ? positive : negative;
      return {
        id: m.id, time: m.time as UTCTimestamp, position: m.position, shape: m.shape, text: m.text,
        color: m.emphasis === 'dim' ? alphaHex(base, 0.35) : base, size: m.emphasis === 'focus' ? 1.4 : 1,
      };
    });
    built.markers.setMarkers(list);
  }, [built, markers]);

  useEffect(() => {
    if (!built) return;
    for (const line of built.lines) built.candles.removePriceLine(line);
    built.lines = lines.map((line) => built.candles.createPriceLine({
      price: line.price, color: toneColor(line.tone, built.tokens), lineWidth: 1,
      lineStyle: line.dashed ? LineStyle.Dashed : LineStyle.Solid,
      // Titles never carry a price; the axis label does, so it is hidden in zen mode.
      axisLabelVisible: !zen, title: line.title,
    }));
  }, [built, lines, zen]);

  // Focus: smoothly zoom to the focused trade once per focus key (and again after a rebuild or new data).
  useEffect(() => {
    if (!built || candles.length === 0) return;
    if (!focus) {
      if (fitted.current !== null) { built.chart.timeScale().fitContent(); fitted.current = null; }
      return;
    }
    if (fitted.current === focus.key) return;
    fitted.current = focus.key;
    // Logical (bar index) range of the focus window, computed from the data: setVisibleRange applies lazily,
    // so reading the range back right after it would still return the old view.
    const fromIndex = candles.findIndex((c) => c.time >= focus.from);
    let toIndex = -1;
    for (let i = candles.length - 1; i >= 0; i -= 1) if ((candles[i]?.time ?? Infinity) <= focus.to) { toIndex = i; break; }
    const scale = built.chart.timeScale();
    if (fromIndex < 0 || toIndex < fromIndex) { scale.fitContent(); return; }
    const end = { from: fromIndex - 0.5, to: toIndex + 0.5 };
    const start = scale.getVisibleLogicalRange();
    if (reducedMotion() || !start) { scale.setVisibleLogicalRange(end); return; }
    // lightweight-charts has no animated range API: interpolate the logical range over a few frames.
    let frame = 0;
    const began = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - began) / 260);
      const e = 1 - (1 - k) ** 3;
      scale.setVisibleLogicalRange({ from: start.from + (end.from - start.from) * e, to: start.to + (end.to - start.to) * e });
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [built, candles, focus]);

  return (
    <div className="kr-host" ref={host} role="img" aria-label={zen ? `${label}（隐私模式：价格已隐藏）` : label}
      data-zen={zen ? 'true' : 'false'} style={{ touchAction: 'pan-y' }}>
      {zen && <span className="kr-zen-badge" aria-hidden="true">{MASK} 价格已隐藏 · 纵轴为涨跌幅</span>}
    </div>
  );
}
