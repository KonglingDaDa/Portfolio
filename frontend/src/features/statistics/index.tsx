import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { api } from '../../contracts/api';
import type { AnalyticsDimension, DimensionBucket, LastRFilter } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import type { RouteParamValue } from '../../components/layout/AppShellContext';
import { CalendarCard } from './CalendarCard';
import type { MonthTotal } from './CalendarCard';
import { KpiCards } from './KpiCards';
import type { PreviousPeriod } from './KpiCards';
import type { RWindow } from './LastRCard';
import { sumDecimals, toFixed } from './shared/decimal';
import {
  buildFilter, IntradayFilterBar, rangeCaption, rangeDates, rangeSpanLabel, shiftMonth, useInstruments, useIntradayFilter,
} from './shared/filters';
import type { RangePreset } from './shared/filters';
import { analyticsDrillBase, bucketDrillParams, drillWorkbook } from './shared/handoff';
import { useApi } from './shared/hooks';
import { ErrorBanner, Loading } from './shared/ui';
import './shared/intraday.css';
import './statistics.css';

// Chart engines (lightweight-charts, ECharts) load in their own chunks.
const EquityCard = lazy(() => import('./EquityCard').then((m) => ({ default: m.EquityCard })));
const LastRCard = lazy(() => import('./LastRCard').then((m) => ({ default: m.LastRCard })));

/** Where a chart point drills to: expand it in History, or locate it in that day's journal review. */
export type TradeTarget = 'history' | 'journal';
export interface TradeRef { trade_id: string; trading_day: string }

/** The equal-length period before each range, for the net P&L comparison chip (none for all-time). */
const previousStep: Record<Exclude<RangePreset, 'all'>, { months: number; label: string }> = {
  month: { months: 1, label: '较上月' }, quarter: { months: 3, label: '较前 3 月' }, year: { months: 12, label: '较去年' },
};

export function StatisticsPage() {
  const { navigate, workbookId, workbooks, prefs, month, date, search } = useAppShell();
  const [filter, setFilter] = useIntradayFilter('quarter');
  const [rWindow, setRWindow] = useState<RWindow>(100);
  const instruments = useInstruments();
  const query = useMemo(() => buildFilter(filter, month, workbookId, prefs.unit), [filter, month, workbookId, prefs.unit]);
  const { from: rangeFrom, to: rangeTo } = rangeDates(filter.range, month);
  const asOf = rangeTo ?? null;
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

  // Previous equal-length period for the net P&L chip. The result carries its own range so a stale answer never shows.
  const step = filter.range === 'all' ? null : previousStep[filter.range];
  const prevMonth = step ? shiftMonth(month, -step.months) : null;
  const prevQuery = useMemo(() => prevMonth ? buildFilter(filter, prevMonth, workbookId, prefs.unit) : null, [filter, prevMonth, workbookId, prefs.unit]);
  const prevOverview = useApi((signal) => prevQuery
    ? api.getOverview(prevQuery, signal).then((o) => ({ o, from: prevQuery.date_from ?? '', to: prevQuery.date_to ?? '' }))
    : Promise.resolve(null), [prevQuery]);
  const previous = useMemo<PreviousPeriod | null>(() => {
    const p = prevOverview.data;
    if (!p || !step || !prevQuery || p.from !== prevQuery.date_from || p.to !== prevQuery.date_to || p.o.unit !== prefs.unit) return null;
    return { label: step.label, from: p.from, to: p.to, kpis: p.o.kp_is };
  }, [prevOverview.data, step, prevQuery, prefs.unit]);

  // 「近 3 月」: each month's total, so the calendar reconciles with the quarter KPI. Sums stay exact decimals.
  const quarterMonths = useApi(async (signal) => {
    if (filter.range !== 'quarter') return null;
    const list = [shiftMonth(month, -2), shiftMonth(month, -1), month];
    const f = buildFilter({ ...filter, range: 'all' }, month, workbookId);
    const all = await Promise.all(list.map((m) => api.getCalendar({ ...f, month: m }, signal)));
    return all.map((c, i): MonthTotal => {
      const rs = c.weeks.flatMap((w) => w.realized_r === null ? [] : [w.realized_r]);
      return {
        month: list[i] ?? c.month, net: toFixed(sumDecimals(c.weeks.map((w) => w.net_pnl)), 6),
        r: rs.length ? toFixed(sumDecimals(rs), 6) : null, trades: c.weeks.reduce((n, w) => n + w.trade_count, 0),
      };
    });
  }, [filter.range, filter.symbol, filter.direction, month, workbookId]);
  const months = filter.range === 'quarter' && quarterMonths.data?.at(-1)?.month === month ? quarterMonths.data : null;
  const outOfRange = Boolean(rangeFrom && rangeTo && (calMonth < rangeFrom.slice(0, 7) || calMonth > rangeTo.slice(0, 7)));

  // Chips follow how often each symbol is traded (all history, current workbook scope).
  const usage = useApi((signal) => api.getBreakdown({ ...(workbookId ? { workbook_id: workbookId } : {}), dimension: 'SYMBOL', unit: '$' }, signal), [workbookId]);
  const symbolUsage = useMemo(() => usage.data ? new Map(usage.data.buckets.map((b) => [b.key, b.trade_count])) : null, [usage.data]);

  // F-day spotlight: hover / keyboard focus previews, a click locks it (aria-pressed on the capsule).
  const [violationLock, setViolationLock] = useState(false);
  const [violationHover, setViolationHover] = useState(false);
  const violationActive = violationLock || violationHover;
  const violationDays = useMemo(() => {
    if (!violationActive || !calendar.data) return null;
    const days = calendar.data.weeks.flatMap((w) => w.days).filter((d) => d.grade === 'F' && d.trade_count > 0).map((d) => d.trading_day);
    return days.length ? new Set(days) : null;
  }, [violationActive, calendar.data]);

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
  // Same drill contract as #analytics, so the bucket's count matches #history.
  const book = drillWorkbook(workbooks, workbookId);
  const drillBucket = useCallback((d: AnalyticsDimension, b: DimensionBucket) => {
    navigate('history', { workbookId: book, params: { ...analyticsDrillBase(query), ...bucketDrillParams(d, b.key) } });
  }, [navigate, book, query]);

  const caption = rangeCaption(filter.range, month);
  const data = overview.data;
  const attribution = useMemo(() => ({ query, caption, onDrill: drillBucket }), [query, caption, drillBucket]);
  // 「全部」 has no calendar bounds: its note is the traded span.
  const span = useMemo(() => {
    if (filter.range !== 'all') return { text: rangeSpanLabel(rangeFrom, rangeTo), from: rangeFrom, to: rangeTo };
    const days = (data?.equity ?? []).map((p) => p.trading_day).sort();
    return { text: rangeSpanLabel(days[0], days.at(-1)), from: days[0], to: days.at(-1) };
  }, [filter.range, rangeFrom, rangeTo, data]);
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
      {/* The topbar breadcrumb already names the page; the heading stays for assistive tech and page-level tests. */}
      <h1 id="page-title" className="shell-sr-only">统计总览</h1>

      <IntradayFilterBar state={filter} onChange={setFilter} instruments={instruments.data} overflow="popover" symbolUsage={symbolUsage}
        rangeNote={span.text && <span className="ix-range-note" title={`统计区间 ${span.from} 至 ${span.to} · ${workbookId ? '当前工作表' : '全部参与统计的实盘工作表'}`}>{span.text}</span>}>
        <button type="button" className="ix-btn ix-btn-primary ix-btn-sm ix-filter-cta" onClick={() => navigate('entry')}><Plus size={14} aria-hidden="true" />录入新交易</button>
      </IntradayFilterBar>
      {instruments.error && <ErrorBanner message={`品种列表读取失败：${instruments.error}`} onRetry={instruments.reload} />}
      {usage.error && <ErrorBanner message={`品种交易笔数读取失败（品种按默认顺序排列）：${usage.error}`} onRetry={usage.reload} />}
      {overview.error && <ErrorBanner message={`统计读取失败：${overview.error}`} onRetry={overview.reload} />}
      {prevOverview.error && <ErrorBanner message={`上一周期统计读取失败：${prevOverview.error}`} onRetry={prevOverview.reload} />}
      {overview.loading && !data && <Loading label="正在计算统计…" />}

      {data && <div className={overview.loading ? 'ix-busy' : undefined}>
        <KpiCards kpis={data.kp_is} equity={data.equity} unit={data.unit} zen={prefs.zen_mode} onMissingR={openMissingR} onDrill={drill}
          previous={previous} recentExpectancy={lastR.data?.at(-1)?.rolling_expectancy ?? null} />
      </div>}

      <div className="ix-stats-main">
        <Suspense fallback={chartFallback('收益曲线', true)}>
          {data ? <EquityCard equity={data.equity} daily={data.daily_pnl} unit={data.unit} zen={prefs.zen_mode} theme={prefs.theme} caption={caption}
            onOpenTrade={openTrade} onOpenDay={openDay} onOpenDayHistory={openDayHistory} highlightDays={violationDays} />
            : <section className="ix-card ix-equity hero-scope" aria-label="收益曲线">{overview.loading ? <Loading /> : null}</section>}
        </Suspense>
        <div>
          {calendar.error && <ErrorBanner message={`日历读取失败：${calendar.error}`} onRetry={calendar.reload} />}
          {quarterMonths.error && <ErrorBanner message={`近 3 月分月对账读取失败：${quarterMonths.error}`} onRetry={quarterMonths.reload} />}
          <CalendarCard data={calendar.data} loading={calendar.loading} month={calMonth} selectedDate={date} unit={prefs.unit} zen={prefs.zen_mode}
            onMonth={setCalMonth} onOpenDay={openDay} onOpenDayHistory={openDayHistory} months={months} outOfRange={outOfRange}
            violation={{ locked: violationLock, onLock: setViolationLock, onFocus: setViolationHover, active: violationActive }} />
        </div>
      </div>

      <Suspense fallback={chartFallback('近 100 单盈亏比')}>
        <LastRCard bars={lastR.data} loading={lastR.loading} error={lastR.error} onRetry={lastR.reload} window={rWindow} onWindow={setRWindow}
          zen={prefs.zen_mode} theme={prefs.theme} asOf={asOf} onOpenTrade={openTrade} attribution={attribution} />
      </Suspense>
    </section>
  );
}
