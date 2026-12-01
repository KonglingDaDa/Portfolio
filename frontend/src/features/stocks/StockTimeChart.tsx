import { Suspense, lazy } from 'react';
import type { ReactNode } from 'react';

// One lightweight-charts wrapper for every stock time series (D1): the overview hero, the
// three-pane performance tear-sheet and the per-holding price chart in the inline dossier.
// Same engine and feel as the intraday equity hero (statistics/EquityCard.tsx). The engine
// loads lazily with the first chart so it stays out of the main bundle.

const TimeChartHost = lazy(() => import('./TimeChartHost'));

export type TimeFormat = 'money' | 'pct' | 'price';
export interface TimePoint { time: string; value: number | null }
export interface TimeMarker { time: string; position: 'aboveBar' | 'belowBar' | 'inBar'; shape: 'arrowUp' | 'arrowDown' | 'circle' | 'square'; color: string; text?: string }
export interface TimePriceLine { price: number; color: string; title: string; dashed?: boolean }

export interface TimeSeriesSpec {
  id: string;
  kind: 'line' | 'area' | 'baseline';
  pane?: number;
  color: string;
  data: TimePoint[];
  format: TimeFormat;
  dashed?: boolean;
  steps?: boolean;
  width?: 1 | 2 | 3;
  /** Area fill: [top, bottom] colors. */
  fill?: [string, string];
  /** Drawdown areas fill from the line up to zero. */
  invert?: boolean;
  /** Baseline (zero) series: colors above / below zero. */
  baseline?: { pos: string; neg: string };
  lastValue?: boolean;
  markers?: TimeMarker[];
  priceLines?: TimePriceLine[];
}

export interface TimeChartProps {
  series: TimeSeriesSpec[];
  /** Pane stretch factors, e.g. [0.6, 0.2, 0.2]. */
  stretch?: number[];
  zen: boolean;
  /** Accessible summary; percentages only, never amounts. */
  label: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** HTML legend for the hovered business day (null = latest). */
  legend?: (time: string | null) => ReactNode;
  onPick?: (time: string) => void;
  footnote?: ReactNode;
}

export function StockTimeChart(props: TimeChartProps) {
  return (
    <Suspense fallback={<div className={`pf-tchart pf-tchart--${props.size ?? 'lg'}`}><div className="pf-tchart-host" role="status" aria-label="图表加载中" /></div>}>
      <TimeChartHost {...props} />
    </Suspense>
  );
}
