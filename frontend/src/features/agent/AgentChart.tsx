import { Suspense, lazy, useMemo, useState } from 'react';
import { ArrowRight, CandlestickChart, Loader2, RefreshCw, ScanLine } from 'lucide-react';
import type { KlineInterval } from '../../contracts/types';
import {
  agentOverlayLines, buildPriceLines, candleData, directionMarker, emaData, legendFor, mergeMarkers, pricePrecision, sequenceMarkers, volumeData,
} from '../../components/charts/klineReplayModel';
import type { AgentPlanLevels } from '../../components/charts/klineReplayModel';
import type { ChartSeries } from './agentModel';
import '../../components/charts/klineReplay.css';

const KlineReplayHost = lazy(() => import('../../components/charts/KlineReplayHost'));

interface Props {
  series: ChartSeries; interval: KlineInterval; symbol: string; zen: boolean;
  plan: AgentPlanLevels | null; direction: 'LONG' | 'SHORT' | null;
  loading: boolean; refreshing: boolean; caption: string;
  onRefresh: () => void; onPrefill: (() => void) | null;
}

/** Left half of #agent: the frozen (or live) snapshot with EMA20, odd bar numbers and the plan's dashed levels. */
export function AgentChart({ series, interval, symbol, zen, plan, direction, loading, refreshing, caption, onRefresh, onPrefill }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const [viewKey, setViewKey] = useState(0);
  const candles = useMemo(() => candleData(series.bars), [series.bars]);
  const volume = useMemo(() => volumeData(series.bars), [series.bars]);
  const ema = useMemo(() => emaData(series.ema), [series.ema]);
  const places = useMemo(() => pricePrecision(series.bars), [series.bars]);
  const markers = useMemo(() => {
    const arrow = plan ? directionMarker(series.seq, direction) : null;
    return mergeMarkers(sequenceMarkers(series.seq), arrow ? [arrow] : []);
  }, [series.seq, plan, direction]);
  const lines = useMemo(() => buildPriceLines(null, plan ? agentOverlayLines(plan) : []), [plan]);
  const legend = useMemo(() => legendFor(series.bars, series.ema, hover, interval, zen, places), [series, hover, interval, zen, places]);

  return (
    <section className="kr-card hero-scope ag-chart" aria-label="K 线快照画布" data-testid="agent-chart">
      <header className="kr-head">
        <h2 className="kr-title"><CandlestickChart size={16} aria-hidden="true" />K 线快照<small>{symbol} · {interval} · {caption}</small></h2>
        <div className="kr-bar">
          <button type="button" className="kr-btn" onClick={() => setViewKey((v) => v + 1)} disabled={candles.length === 0}>
            <ScanLine size={14} aria-hidden="true" />恢复视图
          </button>
          <button type="button" className="kr-btn" onClick={onRefresh} disabled={refreshing} data-testid="agent-refresh-btn">
            {refreshing ? <Loader2 size={14} className="kr-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}刷新行情
          </button>
          {onPrefill && <button type="button" className="kr-btn is-primary" onClick={onPrefill} data-testid="agent-prefill-entry"
            title="把方向、入场、止损与目标带入「交易录入」表单；不会自动保存">
            带入交易录入<ArrowRight size={14} aria-hidden="true" />
          </button>}
        </div>
      </header>
      <div className="kr-legend" data-testid="agent-chart-legend">
        {legend ? <>
          <span>{legend.time}</span>
          <span>O <b>{legend.open}</b></span><span>H <b>{legend.high}</b></span><span>L <b>{legend.low}</b></span><span>C <b>{legend.close}</b></span>
          {legend.change && <b className={legend.up ? 'is-up' : 'is-down'}>{legend.change}</b>}
          {legend.ema && <span className="kr-ema">EMA20 <b className="kr-ema">{legend.ema}</b></span>}
        </> : <span>{loading ? '正在读取 K 线…' : '悬停 K 线查看 O / H / L / C'}</span>}
      </div>
      <div className="kr-stage ag-stage">
        {candles.length > 0 && <Suspense fallback={<div className="kr-loading" role="status"><Loader2 size={18} className="kr-spin" aria-hidden="true" />图表引擎加载中…</div>}>
          <KlineReplayHost key={viewKey} candles={candles} volume={volume} ema={ema} markers={markers} lines={lines} interval={interval} places={places}
            zen={zen} focus={null} label={`${symbol} ${interval} 盘面快照`} onHover={setHover} barSequenceNumbers formingBar={series.forming} />
        </Suspense>}
        {loading && candles.length === 0 && <div className="kr-loading" role="status"><Loader2 size={18} className="kr-spin" aria-hidden="true" />正在读取 K 线…</div>}
        {!loading && candles.length === 0 && <div className="kr-empty" data-testid="agent-chart-empty">
          <strong>暂无 {symbol || '—'} {interval} K 线</strong>
          <p>点「刷新行情」从公开源拉取，或切到「本地缓存」后导入 CSV。</p>
        </div>}
      </div>
      <p className="kr-foot"><span>美东时间 · #n 为已收盘 K 序号（K1 最新）· 虚线：Entry / SL / TP1 / TP2 / 支撑 / 阻力</span>
        {zen && <span>隐私模式：价格与刻度已隐藏</span>}</p>
    </section>
  );
}
