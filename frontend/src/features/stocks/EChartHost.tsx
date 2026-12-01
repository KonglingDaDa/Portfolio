import { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, PieChart, TreemapChart } from 'echarts/charts';
import {
  DataZoomInsideComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, TooltipComponent,
} from 'echarts/components';
import { AxisBreak } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import { chartClass } from './charts';
import type { ChartEventHandler, EChartProps } from './charts';

// Canvas renderer on purpose: chart text stays out of the DOM, and every tooltip
// goes through our formatters (money() masks values in Zen mode).
echarts.use([
  LineChart, BarChart, PieChart, TreemapChart,
  GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, MarkAreaComponent, MarkPointComponent, DataZoomInsideComponent,
  AxisBreak, CanvasRenderer,
]);

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Thin ECharts host: one instance per mount, resized by ResizeObserver, options replaced wholesale. */
export default function EChartHost({ option, label, size = 'md', onEvents }: EChartProps) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.EChartsType | null>(null);
  const handlers = useRef(onEvents);
  handlers.current = onEvents;
  const eventNames = Object.keys(onEvents ?? {}).sort().join(',');

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const chart = echarts.init(element, undefined, { renderer: 'canvas' });
    chartRef.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(element);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !eventNames) return;
    const bound = eventNames.split(',').map((name) => {
      const listener: ChartEventHandler = (params) => handlers.current?.[name]?.(params);
      chart.on(name, listener as never);
      return [name, listener] as const;
    });
    return () => {
      for (const [name, listener] of bound) chart.off(name, listener as never);
    };
  }, [eventNames]);

  useEffect(() => {
    const reduced = reducedMotion();
    const base = option as Record<string, unknown>;
    const animated = reduced ? { ...base, animation: false } : { animationDurationUpdate: 280, ...base };
    chartRef.current?.setOption(animated, { notMerge: true });
  }, [option]);

  return <div ref={ref} className={chartClass(size)} role="img" aria-label={label} style={{ touchAction: 'pan-y' }} />;
}
