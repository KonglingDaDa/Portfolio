import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { api } from '../../contracts/api';
import type { LastRFilter } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { CalendarCard } from './CalendarCard';
import { KpiCards } from './KpiCards';
import type { RWindow } from './LastRCard';
import { buildFilter, IntradayFilterBar, rangeCaption, rangeDates, useInstruments, useIntradayFilter } from './shared/filters';
import { setHistoryPreset } from './shared/handoff';
import { useApi } from './shared/hooks';
import { ErrorBanner, Loading, PageHead } from './shared/ui';
import './shared/intraday.css';
import './statistics.css';

// Chart engines (lightweight-charts, ECharts) load in their own chunks.
const EquityCard = lazy(() => import('./EquityCard').then((m) => ({ default: m.EquityCard })));
const LastRCard = lazy(() => import('./LastRCard').then((m) => ({ default: m.LastRCard })));

export function StatisticsPage() {
  const { navigate, workbookId, prefs, month, setMonth, date } = useAppShell();
  const [filter, setFilter] = useIntradayFilter('quarter');
  const [rWindow, setRWindow] = useState<RWindow>(100);
  const instruments = useInstruments();
  const query = useMemo(() => buildFilter(filter, month, workbookId, prefs.unit), [filter, month, workbookId, prefs.unit]);
  const asOf = rangeDates(filter.range, month).to ?? null;

  const overview = useApi((signal) => api.getOverview(query, signal), [query]);
  const calendar = useApi((signal) => {
    const f = buildFilter({ ...filter, range: 'all' }, month, workbookId);
    return api.getCalendar({ ...f, month }, signal);
  }, [filter.symbol, filter.direction, month, workbookId]);
  const lastR = useApi((signal) => {
    const f: LastRFilter = { ...buildFilter({ ...filter, range: 'all' }, month, workbookId), limit: rWindow };
    if (asOf) f.date_to = asOf;
    return api.getLastR(f, signal);
  }, [filter.symbol, filter.direction, month, workbookId, rWindow, asOf]);

  const openDay = useCallback((day: string) => navigate('journal', { date: day, ...(workbookId ? { workbookId } : {}) }), [navigate, workbookId]);
  const openMissingR = useCallback(() => {
    const { from, to } = rangeDates(filter.range, month);
    setHistoryPreset({ missingR: true, ...(from ? { dateFrom: from } : {}), ...(to ? { dateTo: to } : {}), ...(filter.symbol ? { symbol: filter.symbol } : {}) });
    navigate('history');
  }, [filter.range, filter.symbol, month, navigate]);

  const caption = rangeCaption(filter.range, month);
  const data = overview.data;
  const chartFallback = (label: string, hero = false) => <section className={`ix-card${hero ? ' ix-equity hero-scope' : ''}`} aria-label={label}><Loading label="正在加载图表…" /></section>;
  return (
    <section className="ix-page ix-stats" aria-labelledby="page-title">
      <PageHead title="统计总览"
        description={`${caption} · ${workbookId ? '当前工作表' : '全部参与统计的实盘工作表'} · 单位 ${prefs.unit}`}
        actions={<button type="button" className="ix-btn ix-btn-primary" onClick={() => navigate('entry')}><Plus size={15} aria-hidden="true" />录入新交易</button>} />

      <IntradayFilterBar state={filter} onChange={setFilter} instruments={instruments.data} />
      {instruments.error && <ErrorBanner message={`品种列表读取失败：${instruments.error}`} onRetry={instruments.reload} />}
      {overview.error && <ErrorBanner message={`统计读取失败：${overview.error}`} onRetry={overview.reload} />}
      {overview.loading && !data && <Loading label="正在计算统计…" />}

      {data && <div className={overview.loading ? 'ix-busy' : undefined}>
        <KpiCards kpis={data.kp_is} equity={data.equity} unit={data.unit} zen={prefs.zen_mode} onMissingR={openMissingR} />
      </div>}

      <div className="ix-stats-main">
        <Suspense fallback={chartFallback('收益曲线', true)}>
          {data ? <EquityCard equity={data.equity} daily={data.daily_pnl} unit={data.unit} zen={prefs.zen_mode} theme={prefs.theme} caption={caption} />
            : <section className="ix-card ix-equity hero-scope" aria-label="收益曲线">{overview.loading ? <Loading /> : null}</section>}
        </Suspense>
        <div>
          {calendar.error && <ErrorBanner message={`日历读取失败：${calendar.error}`} onRetry={calendar.reload} />}
          <CalendarCard data={calendar.data} loading={calendar.loading} month={month} selectedDate={date} unit={prefs.unit} zen={prefs.zen_mode}
            onMonth={setMonth} onOpenDay={openDay} />
        </div>
      </div>

      <Suspense fallback={chartFallback('近 100 单盈亏比')}>
        <LastRCard bars={lastR.data} loading={lastR.loading} error={lastR.error} onRetry={lastR.reload} window={rWindow} onWindow={setRWindow}
          zen={prefs.zen_mode} theme={prefs.theme} asOf={asOf} onOpenDay={openDay} />
      </Suspense>
    </section>
  );
}
