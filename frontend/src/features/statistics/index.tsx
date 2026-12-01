import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { api } from '../../contracts/api';
import type { LastRFilter } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import type { RouteParamValue } from '../../components/layout/AppShellContext';
import { CalendarCard } from './CalendarCard';
import { KpiCards } from './KpiCards';
import type { RWindow } from './LastRCard';
import { buildFilter, IntradayFilterBar, rangeCaption, rangeDates, useInstruments, useIntradayFilter } from './shared/filters';
import { useApi } from './shared/hooks';
import { ErrorBanner, Loading, PageHead } from './shared/ui';
import './shared/intraday.css';
import './statistics.css';

// Chart engines (lightweight-charts, ECharts) load in their own chunks.
const EquityCard = lazy(() => import('./EquityCard').then((m) => ({ default: m.EquityCard })));
const LastRCard = lazy(() => import('./LastRCard').then((m) => ({ default: m.LastRCard })));

/** Where a chart point drills to: expand it in History, or locate it in that day's journal review. */
export type TradeTarget = 'history' | 'journal';
export interface TradeRef { trade_id: string; trading_day: string }

export function StatisticsPage() {
  const { navigate, workbookId, prefs, month, date, search } = useAppShell();
  const [filter, setFilter] = useIntradayFilter('quarter');
  const [rWindow, setRWindow] = useState<RWindow>(100);
  const instruments = useInstruments();
  const query = useMemo(() => buildFilter(filter, month, workbookId, prefs.unit), [filter, month, workbookId, prefs.unit]);
  const asOf = rangeDates(filter.range, month).to ?? null;
  const explicitDate = useMemo(() => new URLSearchParams(search).has('date'), [search]);
  // Browsing the calendar never changes the statistics anchor. Reset only on an explicit global selection.
  const anchor = `${month}:${explicitDate ? date : ''}`;
  const [calendarView, setCalendarView] = useState({ anchor, month, auto: true });
  const view = calendarView.anchor === anchor ? calendarView : { anchor, month, auto: false };
  if (calendarView.anchor !== anchor) setCalendarView(view);
  const calMonth = view.month;
  const setCalMonth = (next: string) => setCalendarView({ anchor, month: next, auto: false });

  const overview = useApi((signal) => api.getOverview(query, signal), [query]);
  const calendar = useApi((signal) => {
    const f = buildFilter({ ...filter, range: 'all' }, calMonth, workbookId);
    return api.getCalendar({ ...f, month: calMonth }, signal);
  }, [filter.symbol, filter.direction, calMonth, workbookId]);
  const lastR = useApi((signal) => {
    const f: LastRFilter = { ...buildFilter({ ...filter, range: 'all' }, month, workbookId), limit: rWindow };
    if (asOf) f.date_to = asOf;
    return api.getLastR(f, signal);
  }, [filter.symbol, filter.direction, month, workbookId, rWindow, asOf]);

  /** The current range and instrument / direction, as the shared URL query dictionary. */
  const scope = useMemo<Record<string, RouteParamValue>>(() => {
    const { from, to } = rangeDates(filter.range, month);
    return { from, to, sym: filter.symbol, dir: filter.direction };
  }, [filter.range, filter.symbol, filter.direction, month]);

  const openDay = useCallback((day: string) => navigate('journal', { date: day, params: { jview: 'day' } }), [navigate]);
  const openDayHistory = useCallback((day: string) => navigate('history', { params: { from: day, to: day } }), [navigate]);
  const openTrade = useCallback((target: TradeTarget, trade: TradeRef) => {
    if (target === 'history') navigate('history', { params: { expand: trade.trade_id } });
    else navigate('journal', { date: trade.trading_day, params: { jview: 'day', trade: trade.trade_id } });
  }, [navigate]);
  const drill = useCallback((target: 'history' | 'analytics') => navigate(target, { params: scope }), [navigate, scope]);
  const openMissingR = useCallback(() => navigate('history', { params: { ...scope, missing_r: 1 } }), [navigate, scope]);

  const caption = rangeCaption(filter.range, month);
  const data = overview.data;
  // Month-start self-heal: an empty current month next to a populated curve points at the latest traded month.
  const monthTrades = calendar.data?.weeks.reduce((sum, week) => sum + week.trade_count, 0) ?? null;
  const latestMonth = data?.equity.at(-1)?.trading_day.slice(0, 7) ?? null;
  useEffect(() => {
    if (view.auto && !explicitDate && !calendar.loading && !overview.loading && calMonth === month
      && monthTrades === 0 && latestMonth && latestMonth < month) {
      setCalendarView({ anchor, month: latestMonth, auto: false });
    }
  }, [view.auto, explicitDate, calendar.loading, overview.loading, calMonth, month, monthTrades, latestMonth, anchor]);
  const chartFallback = (label: string, hero = false) => <section className={`ix-card${hero ? ' ix-equity hero-scope' : ''}`} aria-label={label}><Loading label="正在加载图表…" /></section>;
  return (
    <section className="ix-page ix-stats" aria-labelledby="page-title">
      <PageHead compact title="统计总览"
        description={`${caption} · ${workbookId ? '当前工作表' : '全部参与统计的实盘工作表'} · 单位 ${prefs.unit}`}
        actions={<button type="button" className="ix-btn ix-btn-primary" onClick={() => navigate('entry')}><Plus size={15} aria-hidden="true" />录入新交易</button>} />

      <IntradayFilterBar state={filter} onChange={setFilter} instruments={instruments.data} />
      {instruments.error && <ErrorBanner message={`品种列表读取失败：${instruments.error}`} onRetry={instruments.reload} />}
      {overview.error && <ErrorBanner message={`统计读取失败：${overview.error}`} onRetry={overview.reload} />}
      {overview.loading && !data && <Loading label="正在计算统计…" />}

      {data && <div className={overview.loading ? 'ix-busy' : undefined}>
        <KpiCards kpis={data.kp_is} equity={data.equity} unit={data.unit} zen={prefs.zen_mode} onMissingR={openMissingR} onDrill={drill} />
      </div>}

      <div className="ix-stats-main">
        <Suspense fallback={chartFallback('收益曲线', true)}>
          {data ? <EquityCard equity={data.equity} daily={data.daily_pnl} unit={data.unit} zen={prefs.zen_mode} theme={prefs.theme} caption={caption}
            onOpenTrade={openTrade} onOpenDay={openDay} onOpenDayHistory={openDayHistory} />
            : <section className="ix-card ix-equity hero-scope" aria-label="收益曲线">{overview.loading ? <Loading /> : null}</section>}
        </Suspense>
        <div>
          {calendar.error && <ErrorBanner message={`日历读取失败：${calendar.error}`} onRetry={calendar.reload} />}
          <CalendarCard data={calendar.data} loading={calendar.loading} month={calMonth} selectedDate={date} unit={prefs.unit} zen={prefs.zen_mode}
            onMonth={setCalMonth} onOpenDay={openDay} onOpenDayHistory={openDayHistory} />
        </div>
      </div>

      <Suspense fallback={chartFallback('近 100 单盈亏比')}>
        <LastRCard bars={lastR.data} loading={lastR.loading} error={lastR.error} onRetry={lastR.reload} window={rWindow} onWindow={setRWindow}
          zen={prefs.zen_mode} theme={prefs.theme} asOf={asOf} onOpenTrade={openTrade} />
      </Suspense>
    </section>
  );
}
