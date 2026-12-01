import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { AlertTriangle, Scale } from 'lucide-react';
import { api } from '../../contracts/api';
import type { AnalyticsDimension, TiltSummary } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { buildFilter, IntradayFilterBar, rangeCaption, useInstruments, useIntradayFilter } from '../statistics/shared/filters';
import { neg, parseDec, toFixed } from '../statistics/shared/decimal';
import { fmtUnit, num, tone, toneClass } from '../statistics/shared/format';
import { useApi } from '../statistics/shared/hooks';
import { ErrorBanner, Loading, PageHead } from '../statistics/shared/ui';
import { CrossMatrixCard } from './CrossMatrixCard';
import '../statistics/shared/intraday.css';
import './analytics.css';

const MaeMfeCard = lazy(() => import('./MaeMfeCard').then((m) => ({ default: m.MaeMfeCard })));

function tiltMessage(tilt: TiltSummary, zen: boolean) {
  if (tilt.on_plan_trade_count + tilt.off_plan_trade_count === 0) return '尚无评级样本：录单时选择计划遵守度或评级即可看到对比。';
  const offTone = tone(tilt.off_plan_pnl);
  if (offTone === 'positive') return '违纪交易本期净盈利——运气会强化坏习惯，复盘时仍应按违规处理。';
  if (offTone === 'negative') return `若这些违纪单不做，本区间可少亏 ${fmtUnit(tilt.tilt_cost, tilt.unit, zen).replace('+', '')}。`;
  return '本区间违纪交易盈亏持平。';
}

function TiltBanner({ tilt, zen }: { tilt: TiltSummary; zen: boolean }) {
  const u = tilt.unit;
  const on = Math.abs(num(tilt.on_plan_pnl) ?? 0), off = Math.abs(num(tilt.off_plan_pnl) ?? 0);
  const share = on + off > 0 ? (on / (on + off)) * 100 : 50;
  const cost = parseDec(tilt.tilt_cost);
  const signedCost = cost ? toFixed(neg(cost), 6) : null;
  return (
    <section className="ix-card ix-tilt" aria-labelledby="ix-tilt-title">
      <div className="ix-tilt-head">
        <h2 id="ix-tilt-title"><Scale size={17} aria-hidden="true" />违纪代价 Tilt Cost</h2>
        <p className="ix-card-sub">违纪 = F 级或「没按计划」；守纪 = 按计划或 A/B/C 级；免评 {tilt.unrated_trade_count} 笔不计入。</p>
      </div>
      <div className="ix-tilt-body">
        <div className="ix-tilt-side ix-tilt-on">
          <span>按计划交易 · {tilt.on_plan_trade_count} 笔</span>
          <b className={toneClass(tilt.on_plan_pnl)}>{fmtUnit(tilt.on_plan_pnl, u, zen)}</b>
        </div>
        <div className="ix-tilt-mid">
          <div className="ix-tilt-cost"><span>违纪代价</span><b className={toneClass(signedCost)}>{fmtUnit(signedCost, u, zen)}</b></div>
          <div className="ix-tilt-bar" role="img" aria-label={`守纪与违纪盈亏绝对值占比 ${share.toFixed(0)}% 比 ${(100 - share).toFixed(0)}%`}>
            <span className="is-on" style={{ inlineSize: `${share}%` }} /><span className="is-off" style={{ inlineSize: `${100 - share}%` }} />
          </div>
          <p className={`ix-quiet ix-tilt-msg${tone(tilt.off_plan_pnl) === 'positive' ? ' is-warn' : ''}`}>{tone(tilt.off_plan_pnl) === 'positive' && <AlertTriangle size={14} aria-hidden="true" />}{tiltMessage(tilt, zen)}</p>
        </div>
        <div className="ix-tilt-side ix-tilt-off">
          <span>违纪 / 没按计划 · {tilt.off_plan_trade_count} 笔</span>
          <b className={toneClass(tilt.off_plan_pnl)}>{fmtUnit(tilt.off_plan_pnl, u, zen)}</b>
        </div>
      </div>
    </section>
  );
}

export function AnalyticsPage() {
  const { workbookId, prefs, month, navigate } = useAppShell();
  const [filter, setFilter] = useIntradayFilter('all');
  const [axes, setAxes] = useState<{ x: AnalyticsDimension; y: AnalyticsDimension }>({ x: 'SESSION', y: 'WEEKDAY' });
  const instruments = useInstruments();
  const query = useMemo(() => buildFilter(filter, month, workbookId, prefs.unit), [filter, month, workbookId, prefs.unit]);
  const tilt = useApi((signal) => api.getTilt(query, signal), [query]);
  const matrix = useApi((signal) => api.getCrossMatrix({ ...query, x: axes.x, y: axes.y }, signal), [query, axes]);
  const scatter = useApi((signal) => api.getMAEMFE(query, signal), [query]);
  const openDay = useCallback((day: string) => navigate('journal', { date: day, ...(workbookId ? { workbookId } : {}) }), [navigate, workbookId]);

  return (
    <section className="ix-page ix-analytics" aria-labelledby="page-title">
      <PageHead title="深度分析"
        description={`${rangeCaption(filter.range, month)} · 违纪代价、维度交叉与 MAE/MFE 诊断 · 单位 ${prefs.unit}`} />
      <IntradayFilterBar state={filter} onChange={setFilter} instruments={instruments.data} />
      {tilt.error && <ErrorBanner message={`违纪统计读取失败：${tilt.error}`} onRetry={tilt.reload} />}
      {tilt.loading && !tilt.data && <Loading />}
      {tilt.data && <div className={tilt.loading ? 'ix-busy' : undefined}><TiltBanner tilt={tilt.data} zen={prefs.zen_mode} /></div>}
      <CrossMatrixCard data={matrix.data} loading={matrix.loading} error={matrix.error} onRetry={matrix.reload}
        x={axes.x} y={axes.y} onAxes={(x, y) => setAxes({ x, y })} zen={prefs.zen_mode} />
      <Suspense fallback={<section className="ix-card" aria-label="MAE / MFE"><Loading label="正在加载图表…" /></section>}>
        <MaeMfeCard points={scatter.data} loading={scatter.loading} error={scatter.error} onRetry={scatter.reload}
          zen={prefs.zen_mode} theme={prefs.theme} onOpenDay={openDay} />
      </Suspense>
    </section>
  );
}
