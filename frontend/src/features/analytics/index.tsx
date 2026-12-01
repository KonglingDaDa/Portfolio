import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { api } from '../../contracts/api';
import type { AnalyticsDimension, DimensionBucket, TradeDetail } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { buildFilter, IntradayFilterBar, rangeCaption, useInstruments, useIntradayFilter } from '../statistics/shared/filters';
import { analyticsDrillBase, bucketDrillParams, drillWorkbook } from '../statistics/shared/handoff';
import { useApi } from '../statistics/shared/hooks';
import { Loading, PageHead } from '../statistics/shared/ui';
import { CrossMatrixCard } from './CrossMatrixCard';
import { DimensionLeaderboardCard } from './DimensionLeaderboardCard';
import { ExpectancyCard, TiltCard } from './EdgeCards';
import '../statistics/shared/intraday.css';
import './analytics.css';

const MaeMfeCard = lazy(() => import('./MaeMfeCard').then((m) => ({ default: m.MaeMfeCard })));
const StructureCards = lazy(() => import('./StructureCards').then((m) => ({ default: m.StructureCards })));

/**
 * Five-layer attribution workbench: ① expectancy + tilt, ② one-dimension leaderboard, ③ session and
 * holding-time structure, ④ two-dimension matrix with totals, ⑤ MAE/MFE quadrants. Every figure drills
 * into #history with the same range, symbol and direction (URL contract in shared/handoff).
 */
export function AnalyticsPage() {
  const { workbookId, workbooks, prefs, month, navigate } = useAppShell();
  const [filter, setFilter] = useIntradayFilter('all');
  const [dimension, setDimension] = useState<AnalyticsDimension>('SETUP');
  const [axes, setAxes] = useState<{ x: AnalyticsDimension; y: AnalyticsDimension }>({ x: 'SESSION', y: 'WEEKDAY' });
  const instruments = useInstruments();
  const query = useMemo(() => buildFilter(filter, month, workbookId, prefs.unit), [filter, month, workbookId, prefs.unit]);
  const overview = useApi((signal) => api.getOverview(query, signal), [query]);
  const tilt = useApi((signal) => api.getTilt(query, signal), [query]);
  const board = useApi((signal) => api.getBreakdown({ ...query, dimension }, signal), [query, dimension]);
  const sessions = useApi((signal) => api.getBreakdown({ ...query, dimension: 'SESSION' }, signal), [query]);
  const holds = useApi((signal) => api.getBreakdown({ ...query, dimension: 'HOLD_DURATION' }, signal), [query]);
  const matrix = useApi((signal) => api.getCrossMatrix({ ...query, x: axes.x, y: axes.y }, signal), [query, axes]);
  const rowTotals = useApi((signal) => api.getBreakdown({ ...query, dimension: axes.y }, signal), [query, axes.y]);
  const colTotals = useApi((signal) => api.getBreakdown({ ...query, dimension: axes.x }, signal), [query, axes.x]);
  const scatter = useApi((signal) => api.getMAEMFE(query, signal), [query]);

  const book = drillWorkbook(workbooks, workbookId);
  const drill = useCallback((params: Record<string, string>) => {
    navigate('history', { workbookId: book, params: { ...analyticsDrillBase(query), ...params } });
  }, [navigate, book, query]);
  const drillBucket = useCallback((d: AnalyticsDimension, b: DimensionBucket) => drill(bucketDrillParams(d, b.key)), [drill]);
  const openHistory = useCallback((t: TradeDetail) => navigate('history', { workbookId: t.workbook_id, params: { expand: t.id } }), [navigate]);
  const openDay = useCallback((t: TradeDetail) => navigate('journal', { date: t.trading_day, workbookId: t.workbook_id, params: { jview: 'day', trade: t.id } }), [navigate]);
  const kpis = overview.data?.kp_is ?? null;
  const streaks = sessions.data?.streaks ?? board.data?.streaks ?? null;
  const zen = prefs.zen_mode;

  return (
    <section className="ix-page ix-analytics" aria-labelledby="page-title">
      <PageHead title="深度分析"
        description={`${rangeCaption(filter.range, month)} · 期望值 → 单维排行 → 时段/持仓结构 → 双维矩阵 → MAE/MFE，任一数字可穿透到交易历史 · 单位 ${prefs.unit}`} />
      <IntradayFilterBar state={filter} onChange={setFilter} instruments={instruments.data} />
      {!workbookId && !book && <p className="ix-notice">统计口径为「全部参与统计的实盘工作表」；下钻到交易历史时会列出全部工作表，请在顶栏选定工作表以保持笔数一致。</p>}

      <div className="an-pair an-pair-l1">
        <ExpectancyCard kpis={kpis} unit={overview.data?.unit ?? prefs.unit} streaks={streaks} loading={overview.loading} error={overview.error} onRetry={overview.reload} zen={zen} />
        <TiltCard tilt={tilt.data} loading={tilt.loading} error={tilt.error} onRetry={tilt.reload} zen={zen} onDrill={(value) => drill({ tilt: value })} />
      </div>

      <DimensionLeaderboardCard data={board.data} loading={board.loading} error={board.error} onRetry={board.reload}
        dimension={dimension} onDimension={setDimension} zen={zen} onDrill={(b) => drillBucket(board.data?.dimension ?? dimension, b)} />

      <Suspense fallback={<section className="ix-card" aria-label="时段与持仓结构"><Loading label="正在加载图表…" /></section>}>
        <StructureCards sessions={sessions} holds={holds} theme={prefs.theme} zen={zen} onPick={drillBucket} />
      </Suspense>

      <CrossMatrixCard data={matrix.data} loading={matrix.loading} error={matrix.error} onRetry={matrix.reload}
        x={axes.x} y={axes.y} onAxes={(x, y) => setAxes({ x, y })} zen={zen}
        rowTotals={rowTotals.data} colTotals={colTotals.data} grand={kpis ? { count: kpis.trade_count, net: kpis.net_pnl } : null} onDrill={drill} />

      <Suspense fallback={<section className="ix-card" aria-label="MAE / MFE"><Loading label="正在加载图表…" /></section>}>
        <MaeMfeCard points={scatter.data} loading={scatter.loading} error={scatter.error} onRetry={scatter.reload}
          zen={zen} theme={prefs.theme} onOpenDay={openDay} onOpenHistory={openHistory} onDrill={(value) => drill({ excursion: value })} />
      </Suspense>
    </section>
  );
}
