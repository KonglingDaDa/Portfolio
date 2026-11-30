import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react';
import { api } from '../../contracts/api';
import type { CalendarDay, Unit } from '../../contracts/types';
import { addDecimals, money, monthWeeks, mondayOf, rText, shiftDay, toneClass, WEEKDAY_CN, weekdayOf } from './format';
import { describeError, isAbort } from './labels';
import { GradeSeal } from './ui';

interface Props {
  workbookId: string;
  date: string;
  onPick: (day: string) => void;
  zen: boolean;
  unit: Unit;
  revision: number;
}

/** Collapsible week strip (Mon–Fri + weekly total) that expands to the full month. */
export function WeekStrip({ workbookId, date, onPick, zen, unit, revision }: Props) {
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
            return <button key={day} type="button" role="gridcell" aria-selected={active} aria-current={active ? 'date' : undefined}
              className={`jr-day-cell ${tone}${outside ? ' is-outside' : ''}${cell?.grade === 'F' ? ' is-violated' : ''}`}
              onClick={() => onPick(day)} title={`${day} ${WEEKDAY_CN[weekdayOf(day)]}`}>
              <span className="jr-day-top"><span className="jr-day-no">{Number(day.slice(8))}</span>{cell && cell.grade !== 'NONE' && <GradeSeal grade={cell.grade} />}</span>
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
