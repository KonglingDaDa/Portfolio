import { useEffect, useRef, useState } from 'react';
import {
  AreaSeries, BaselineSeries, CrosshairMode, LineSeries, LineStyle, LineType, createChart, createSeriesMarkers,
} from 'lightweight-charts';
import type { IChartApi, ISeriesApi, MouseEventParams, SeriesMarker, SeriesType, Time } from 'lightweight-charts';
import { alphaHex, useTheme } from './charts';
import type { TimeChartProps, TimeFormat, TimePoint } from './StockTimeChart';

// lightweight-charts host behind the lazy StockTimeChart wrapper (loaded with the first chart).

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;

function timeKey(time: Time | undefined): string | null {
  if (time == null) return null;
  if (typeof time === 'string') return time;
  if (typeof time === 'number') return new Date(time * 1000).toISOString().slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${time.year}-${pad(time.month)}-${pad(time.day)}`;
}

/** Ascending, unique business days; null values become whitespace points. */
function clean(points: TimePoint[]) {
  const map = new Map<string, number | null>();
  for (const point of points) {
    if (!dayPattern.test(point.time)) continue;
    map.set(point.time, point.value != null && Number.isFinite(point.value) ? point.value : null);
  }
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([time, value]) => (value == null ? { time } : { time, value }));
}

function compactMoney(v: number) {
  const a = Math.abs(v);
  const sign = v < 0 ? '−' : '';
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(2)}M`;
  if (a >= 10_000) return `${sign}$${(a / 1000).toFixed(1)}k`;
  return `${sign}$${a.toFixed(a >= 1000 ? 0 : 2)}`;
}

function formatter(format: TimeFormat, zen: boolean) {
  if (format === 'pct') return (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`;
  if (zen) return () => '•••';
  return format === 'money' ? compactMoney : (v: number) => `$${v.toFixed(2)}`;
}

function readTokens(element: Element) {
  const css = getComputedStyle(element);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return { text: v('--text', '#888888'), quiet: v('--quiet', '#888888'), border: v('--border', '#444444'), raised: v('--raised', '#333333'), font: v('--font-mono', 'monospace') };
}

export default function TimeChartHost({ series, stretch, zen, label, size = 'lg', legend, onPick, footnote }: TimeChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const theme = useTheme();
  const [hover, setHover] = useState<string | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;

  useEffect(() => {
    const element = host.current;
    if (!element || series.length === 0) return;
    const tokens = readTokens(element);
    const chart: IChartApi = createChart(element, {
      autoSize: true,
      layout: {
        background: { color: 'transparent' }, textColor: tokens.quiet, fontSize: 11, fontFamily: tokens.font,
        panes: { separatorColor: tokens.border, separatorHoverColor: alphaHex(tokens.border, 0.6), enableResize: false },
        attributionLogo: false,
      },
      grid: { vertLines: { color: alphaHex(tokens.border, 0.28) }, horzLines: { color: alphaHex(tokens.border, 0.55) } },
      rightPriceScale: { borderColor: tokens.border, scaleMargins: { top: 0.1, bottom: 0.08 } },
      timeScale: { borderColor: tokens.border, fixLeftEdge: true, fixRightEdge: true, rightOffset: 1, minBarSpacing: 0.5 },
      localization: { locale: 'zh-CN', dateFormat: 'yyyy-MM-dd' },
      crosshair: {
        mode: CrosshairMode.Magnet,
        horzLine: { color: alphaHex(tokens.quiet, 0.6), labelBackgroundColor: tokens.raised, labelVisible: true },
        vertLine: { color: alphaHex(tokens.quiet, 0.6), labelBackgroundColor: tokens.raised },
      },
      handleScroll: { vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: false },
    });

    for (const spec of series) {
      const fmt = formatter(spec.format, zen);
      const hideLabels = zen && spec.format !== 'pct';
      const common = {
        priceLineVisible: false,
        lastValueVisible: (spec.lastValue ?? false) && !hideLabels,
        priceFormat: { type: 'custom' as const, formatter: fmt, minMove: 0.01 },
        crosshairMarkerRadius: 3,
      };
      const lineStyle = spec.dashed ? LineStyle.Dashed : LineStyle.Solid;
      const pane = spec.pane ?? 0;
      let api: ISeriesApi<SeriesType>;
      if (spec.kind === 'area') {
        api = chart.addSeries(AreaSeries, {
          ...common, lineColor: spec.color, lineWidth: spec.width ?? 2, lineStyle,
          topColor: spec.fill?.[0] ?? alphaHex(spec.color, 0.32), bottomColor: spec.fill?.[1] ?? alphaHex(spec.color, 0.01),
          invertFilledArea: spec.invert ?? false, lineType: spec.steps ? LineType.WithSteps : LineType.Simple,
        }, pane);
      } else if (spec.kind === 'baseline') {
        const pos = spec.baseline?.pos ?? spec.color, neg = spec.baseline?.neg ?? spec.color;
        api = chart.addSeries(BaselineSeries, {
          ...common, baseValue: { type: 'price', price: 0 }, lineWidth: spec.width ?? 2,
          topLineColor: pos, topFillColor1: alphaHex(pos, 0.28), topFillColor2: alphaHex(pos, 0.04),
          bottomLineColor: neg, bottomFillColor1: alphaHex(neg, 0.04), bottomFillColor2: alphaHex(neg, 0.28),
        }, pane);
      } else {
        api = chart.addSeries(LineSeries, {
          ...common, color: spec.color, lineWidth: spec.width ?? 2, lineStyle,
          lineType: spec.steps ? LineType.WithSteps : LineType.Simple,
        }, pane);
      }
      api.setData(clean(spec.data));
      if (spec.markers?.length) {
        const markers: SeriesMarker<Time>[] = spec.markers
          .filter((m) => dayPattern.test(m.time))
          .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
          .map((m) => ({ time: m.time, position: m.position, shape: m.shape, color: m.color, text: m.text ?? '', size: 1 }));
        createSeriesMarkers(api, markers);
      }
      for (const line of spec.priceLines ?? []) {
        if (!Number.isFinite(line.price)) continue;
        api.createPriceLine({
          price: line.price, color: line.color, lineWidth: 1, lineStyle: line.dashed ? LineStyle.Dashed : LineStyle.Solid,
          axisLabelVisible: !zen, title: zen ? '' : line.title,
        });
      }
    }
    const panes = chart.panes();
    stretch?.forEach((factor, i) => panes[i]?.setStretchFactor(factor));
    chart.timeScale().fitContent();

    const onMove = (param: MouseEventParams<Time>) => setHover(param.point ? timeKey(param.time) : null);
    const onDouble = () => chart.timeScale().fitContent();
    const onClick = (param: MouseEventParams<Time>) => {
      const key = timeKey(param.time);
      if (key) pick.current?.(key);
    };
    chart.subscribeCrosshairMove(onMove);
    chart.subscribeDblClick(onDouble);
    chart.subscribeClick(onClick);
    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      chart.unsubscribeDblClick(onDouble);
      chart.unsubscribeClick(onClick);
      chart.remove();
      setHover(null);
    };
  }, [series, stretch, zen, theme]);

  return (
    <div className={`pf-tchart pf-tchart--${size}`}>
      {legend && <div className="pf-tlegend" aria-live="off">{legend(hover)}</div>}
      <div ref={host} className="pf-tchart-host" role="img" aria-label={label} style={{ touchAction: 'pan-y' }} />
      {footnote && <p className="pf-tchart-foot">{footnote}</p>}
    </div>
  );
}
