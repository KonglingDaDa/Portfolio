import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, ChevronUp } from 'lucide-react';
import { api } from '../../contracts/api';
import type { CalendarDay, Unit } from '../../contracts/types';
import { addDecimals, money, monthWeeks, mondayOf, rText, shiftDay, todayET, toneClass, WEEKDAY_CN, weekdayOf } from './format';
import { describeError, isAbort } from './labels';
import { GradeSeal } from './ui';

interface Props {
  workbookId: string;
  date: string;
  onPick: (day: string) => void;
  /** Jump to the previous (-1) or next (+1) day that has trades. */
  onJump: (direction: -1 | 1) => void;
  jumping: boolean;
  zen: boolean;
  unit: Unit;
  revision: number;
  /** Days with unconfirmed AI drafts (violet dot). */
  aiDays?: ReadonlySet<string>;
  /** Days with an AI diagnosis in flight (animated violet dot). */
  diagnosingDays?: ReadonlySet<string>;
}

const SEARCH_MONTHS = 24;

function shiftMonth(month: string, delta: number) {
  const [year = 1970, value = 1] = month.split('-').map(Number);
  const at = new Date(Date.UTC(year, value - 1 + delta, 1));
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Previous / next weekday (Mon–Fri) from `day`. */
export function shiftWeekday(day: string, direction: -1 | 1) {
  let next = shiftDay(day, direction);
  while (weekdayOf(next) === 0 || weekdayOf(next) === 6) next = shiftDay(next, direction);
  return next;
}

/**
 * The nearest day strictly before (-1) or after (+1) `from` with at least one trade in the workbook,
 * scanning month calendars outward for up to two years. Null when there is none.
 */
export async function findTradeDay(workbookId: string, from: string, direction: -1 | 1, signal?: AbortSignal): Promise<string | null> {
  let month = from.slice(0, 7);
  for (let step = 0; step < SEARCH_MONTHS; step += 1) {
    const calendar = await api.getCalendar({ month, workbook_id: workbookId }, signal);
    const days = calendar.weeks.flatMap((week) => week.days)
      .filter((day) => day.trade_count > 0 && (direction > 0 ? day.trading_day > from : day.trading_day < from))
      .map((day) => day.trading_day)
      .sort();
    const hit = direction > 0 ? days[0] : days.at(-1);
    if (hit) return hit;
    month = shiftMonth(month, direction);
  }
  return null;
}

/** Collapsible week strip (Mon–Fri + weekly total) that expands to the full month. */
export function WeekStrip({ workbookId, date, onPick, onJump, jumping, zen, unit, revision, aiDays, diagnosingDays }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [days, setDays] = useState<Map<string, CalendarDay>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const weeks = useMemo(() => {
    const monday = mondayOf(date);
    const current = Array.from({ length: 5 }, (_, index) => shiftDay(monday, index));
    return expanded ? monthWeeks(date) : [current];
  }, [date, expanded]);
  const months = useMemo(() => Array.from(new Set(weeks.flat().map((day) => day.slice(0, 7)))).sort(), [weeks]);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    Promise.all(months.map((month) => api.getCalendar({ month, workbook_id: workbookId }, controller.signal))).then((results) => {
      const next = new Map<string, CalendarDay>();
      for (const month of results) for (const week of month.weeks) for (const day of week.days) next.set(day.trading_day, day);
      setDays(next);
    }, (reason: unknown) => { if (!isAbort(reason)) setError(describeError(reason, '读取日历')); });
    return () => controller.abort();
  }, [months.join(','), workbookId, revision]); // eslint-disable-line react-hooks/exhaustive-deps

  const value = (net: string | null | undefined, r: string | null | undefined) => unit === 'R' ? rText(r ?? null) : money(net ?? null, zen, true);

  return <nav className="jr-week" aria-label="交易日导航">
    <div className="jr-week-bar">
      <button type="button" className="jr-icon-btn" aria-label={expanded ? '上个月' : '上一周'} onClick={() => onPick(expanded ? shiftDay(`${date.slice(0, 7)}-01`, -1) : shiftDay(mondayOf(date), -3))}>
        <ChevronLeft size={16} aria-hidden="true" />
      </button>
      <strong className="jr-week-label">{expanded ? `${date.slice(0, 7)} 整月` : `${mondayOf(date)} 当周`}</strong>
      <button type="button" className="jr-icon-btn" aria-label={expanded ? '下个月' : '下一周'} onClick={() => onPick(expanded ? shiftDay(`${date.slice(0, 7)}-28`, 7).slice(0, 8) + '01' : shiftDay(mondayOf(date), 7))}>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
      <span className="jr-spacer" />
      {error && <span className="jr-error-text">{error}</span>}
      <fieldset className="jr-week-jump" aria-label="快捷跳日">
        <button type="button" className="jr-chip-btn" disabled={jumping} onClick={() => onJump(-1)} aria-keyshortcuts="Shift+BracketLeft"
          aria-label="上一个有交易的日子"><ChevronsLeft size={14} aria-hidden="true" />有交易日</button>
        <button type="button" className="jr-chip-btn" disabled={date === todayET()} onClick={() => onPick(todayET())}>今天</button>
        <button type="button" className="jr-chip-btn" disabled={jumping} onClick={() => onJump(1)} aria-keyshortcuts="Shift+BracketRight"
          aria-label="下一个有交易的日子">有交易日<ChevronsRight size={14} aria-hidden="true" /></button>
      </fieldset>
      <span className="jr-week-keys" aria-hidden="true"><kbd>[</kbd><kbd>]</kbd> 切日 · <kbd>⇧</kbd><kbd>[</kbd><kbd>]</kbd> 跳有交易日</span>
      <button type="button" className="jr-chip-btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? <>收起为当周 <ChevronUp size={14} aria-hidden="true" /></> : <>展开整月 <ChevronDown size={14} aria-hidden="true" /></>}
      </button>
    </div>
    <div className="jr-week-grid" role="grid" aria-label="交易日">
      <div className="jr-week-row jr-week-head" role="row">
        {[1, 2, 3, 4, 5].map((weekday) => <span key={weekday} role="columnheader">{WEEKDAY_CN[weekday]}</span>)}
        <span role="columnheader">周汇总</span>
      </div>
      {weeks.map((week) => {
        const cells = week.map((day) => days.get(day));
        const net = addDecimals(cells.map((cell) => cell?.net_pnl));
        const rs = cells.map((cell) => cell?.realized_r).filter((r): r is string => r != null);
        const count = cells.reduce((sum, cell) => sum + (cell?.trade_count ?? 0), 0);
        return <div className="jr-week-row" role="row" key={week[0]}>
          {week.map((day) => {
            const cell = days.get(day);
            const outside = day.slice(0, 7) !== date.slice(0, 7) && expanded;
            const active = day === date;
            const tone = cell && cell.trade_count > 0 ? toneClass(cell.net_pnl) : '';
            const diagnosing = diagnosingDays?.has(day) ?? false;
            const aiPending = aiDays?.has(day) ?? false;
            return <button key={day} type="button" role="gridcell" aria-selected={active} aria-current={active ? 'date' : undefined}
              className={`jr-day-cell ${tone}${outside ? ' is-outside' : ''}${cell?.grade === 'F' ? ' is-violated' : ''}`}
              onClick={() => onPick(day)} title={`${day} ${WEEKDAY_CN[weekdayOf(day)]}${diagnosing ? ' · AI 诊断中' : ''}${aiPending ? ' · 有未确认的 AI 草稿' : ''}`}>
              <span className="jr-day-top"><span className="jr-day-no">{Number(day.slice(8))}
                {diagnosing
                  ? <span className="jr-ai-dot is-diagnosing" data-diagnosing="true" role="img" aria-label="AI 诊断中" />
                  : aiPending && <span className="jr-ai-dot" role="img" aria-label="有未确认的 AI 草稿" />}
              </span>{cell && cell.grade !== 'NONE' && <GradeSeal grade={cell.grade} />}</span>
              {cell && cell.trade_count > 0
                ? <><span className={`jr-day-val ${unit === 'R' ? toneClass(cell.realized_r) : tone}`}>{value(cell.net_pnl, cell.realized_r)}</span><small>{cell.trade_count} 笔</small></>
                : <small className="jr-muted">—</small>}
            </button>;
          })}
          <div role="gridcell" className={`jr-day-cell jr-week-total ${count ? toneClass(net) : ''}`}>
            <span className="jr-day-no">合计</span>
            {count > 0 ? <><span className="jr-day-val">{value(net, rs.length ? addDecimals(rs) : null)}</span><small>{count} 笔</small></> : <small className="jr-muted">—</small>}
          </div>
        </div>;
      })}
    </div>
  </nav>;
}
