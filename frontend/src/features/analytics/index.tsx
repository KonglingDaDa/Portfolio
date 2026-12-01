import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { api } from '../../contracts/api';
import type { AnalyticsAuditResponse, AnalyticsDimension, DimensionBucket, TradeDetail } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { buildFilter, IntradayFilterBar, rangeCaption, useInstruments, useIntradayFilter } from '../statistics/shared/filters';
import { analyticsDrillBase, bucketDrillParams, drillWorkbook } from '../statistics/shared/handoff';
import { useApi } from '../statistics/shared/hooks';
import { Loading, PageHead } from '../statistics/shared/ui';
import { AuditReport } from '../stocks/ai/AuditReport';
import { useAudit } from '../stocks/ai/useAudit';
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
  const auditKey = JSON.stringify(query);
  const audit = useAudit(auditKey, (signal) => api.auditAnalytics(query, signal), (r: AnalyticsAuditResponse) => r);
  const scopeText = [rangeCaption(filter.range, month), filter.symbol || '全部品种', filter.direction === 'LONG' ? '做多' : filter.direction === 'SHORT' ? '做空' : '多空合并',
    workbookId ? workbooks.find((w) => w.id === workbookId)?.name ?? '' : '合并 LIVE 工作表'].filter(Boolean).join(' · ');
  const openTrade = useCallback((id: string) => navigate('history', { workbookId: book, params: { expand: id } }), [navigate, book]);

  return (
    <section className="ix-page ix-analytics" aria-labelledby="page-title">
      <PageHead compact title="深度分析"
        description={`${rangeCaption(filter.range, month)} · 期望值 → 单维排行 → 时段/持仓结构 → 双维矩阵 → MAE/MFE，任一数字可穿透到交易历史 · 单位 ${prefs.unit}`} />
      <IntradayFilterBar state={filter} onChange={setFilter} instruments={instruments.data}>
        <button type="button" className="ai-trigger an-audit-trigger" aria-expanded={audit.open} disabled={audit.state?.status === 'loading'}
          title="按当前筛选，让 AI 基于五层归因数据找出隐蔽亏钱点与下一周期过滤规则" onClick={audit.start}>
          <Sparkles size={14} aria-hidden="true" />{audit.state?.status === 'loading' ? '体检中…' : 'AI 漏水点体检'}
        </button>
      </IntradayFilterBar>
      {audit.state && <AuditReport title="AI 漏水点体检 · 五层归因" scope={scopeText} state={audit.state} zen={zen}
        findingsTitle="隐蔽亏钱黑洞" lessonsTitle="下一周期过滤规则" onRerun={audit.start} onClose={audit.close} onOpenTrade={openTrade} />}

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
        rowTotals={rowTotals.data} colTotals={colTotals.data} grand={kpis ? { count: prefs.unit === 'R' ? kpis.valid_r_count : kpis.trade_count, net: kpis.net_pnl } : null} onDrill={drill} />

      <Suspense fallback={<section className="ix-card" aria-label="MAE / MFE"><Loading label="正在加载图表…" /></section>}>
        <MaeMfeCard points={scatter.data} loading={scatter.loading} error={scatter.error} onRetry={scatter.reload}
          zen={zen} theme={prefs.theme} onOpenDay={openDay} onOpenHistory={openHistory} onDrill={(value) => drill({ excursion: value })} />
      </Suspense>
    </section>
  );
}
