import { CalendarDays, ChevronLeft, ChevronRight, List } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { CalendarDay, CalendarMonth, Decimal, Unit } from '../../contracts/types';
import { fmtR, fmtUnit, fmtUnitCompact, num, tone, toneClass } from './shared/format';
import { GradeBadge, Loading } from './shared/ui';
import { shiftMonth } from './shared/filters';
import { todayET } from '../../components/layout/AppShellContext';
import { InfoTip } from '../../components/ui/InfoTip';

/** One month of the selected quarter, for the reconciliation tags above the grid. */
export interface MonthTotal { month: string; net: Decimal; r: Decimal | null; trades: number }

interface Props {
  data: CalendarMonth | null; loading: boolean; month: string; selectedDate: string; unit: Unit; zen: boolean;
  onMonth: (month: string) => void; onOpenDay: (day: string) => void; onOpenDayHistory: (day: string) => void;
  /** The quarter's months (only for the 「近 3 月」 range); their sum is the KPI net P&L. */
  months: MonthTotal[] | null;
  /** The browsed month lies outside the statistics range. */
  outOfRange: boolean;
  /** F-day spotlight: `locked` is the pressed state; `onFocus` reports hover / focus (true) and leave (false). */
  violation: { locked: boolean; onLock: (locked: boolean) => void; onFocus: (active: boolean) => void; active: boolean };
}

const weekdayNames = ['周一', '周二', '周三', '周四', '周五'];
const isoWeekday = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
/** An F day never wears the gain / loss fill: the wine warning ground replaces it; its figure keeps its own sign colour. */
function dayTone(traded: boolean, violation: boolean, value: Decimal | null) {
  if (violation) return 'violation';
  return traded ? tone(value) : 'neutral';
}

export function CalendarCard({ data, loading, month, selectedDate, unit, zen, onMonth, onOpenDay, onOpenDayHistory, months, outOfRange, violation }: Props) {
  const today = todayET();
  const pick = (net: Decimal, r: Decimal | null) => unit === 'R' ? r : net;
  const show = (net: Decimal, r: Decimal | null) => unit === 'R' ? fmtR(r) : fmtUnit(net, unit, zen);
  const brief = (net: Decimal, r: Decimal | null) => unit === 'R' ? fmtR(r) : fmtUnitCompact(net, unit, zen);
  const allDays = data?.weeks.flatMap((w) => w.days) ?? [];
  // Heat is normalised on disciplined days only: one outsized violation day must not wash out the month.
  const peak = Math.max(1e-9, ...allDays.filter((d) => d.grade !== 'F').map((d) => Math.abs(num(pick(d.net_pnl, d.realized_r)) ?? 0)));
  const intensity = (d: CalendarDay) => {
    if (d.trade_count === 0) return 0;
    return Math.min(1, Math.abs(num(pick(d.net_pnl, d.realized_r)) ?? 0) / peak);
  };
  const [y, m] = month.split('-');
  const violatedValue = data ? pick(data.violated_net_pnl, data.violated_r) : null;
  const violatedTone = tone(violatedValue);
  const violated = data?.violated_days ?? 0;

  return (
    <section className={`ix-card ix-calendar${violation.active && violated > 0 ? ' is-f-focus' : ''}`} aria-labelledby="ix-cal-title">
      <div className="ix-card-head">
        <div>
          <h2 id="ix-cal-title"><CalendarDays size={17} aria-hidden="true" />交易日历<InfoTip content="点日期进入当日复盘，点笔数查看当日流水。翻月仅浏览日历，不改变统计区间。金额按美元净额显示；R 模式不计缺 R 单。F 违纪日一律为酒红斜纹底 + F 圆章，即使当天盈利也不计入盈利绿；悬停或点击「F 违纪」胶囊可在左侧收益曲线上高亮这些天的交易。" /></h2>
        </div>
        <div className="ix-card-tools">
          {outOfRange && <span className="ix-cal-browse" title="该月不在当前统计区间内，仅浏览日历；上方 KPI 与曲线仍按统计区间计算">浏览中</span>}
          <fieldset className="ix-month-switch" aria-label="切换月份">
            <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" aria-label="上个月" onClick={() => onMonth(shiftMonth(month, -1))}><ChevronLeft size={16} aria-hidden="true" /></button>
            <span aria-live="polite">{y} 年 {m} 月</span>
            <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" aria-label="下个月" onClick={() => onMonth(shiftMonth(month, 1))}><ChevronRight size={16} aria-hidden="true" /></button>
          </fieldset>
        </div>
      </div>

      {(data || months) && <div className="ix-discipline">
        {months && <fieldset className="ix-cal-months" aria-label="近 3 月分月对账，点击切换日历月份">
          {months.map((mt) => {
            const value = pick(mt.net, mt.r);
            const label = `${Number(mt.month.slice(5))}月`;
            const text = mt.trades ? brief(mt.net, mt.r) : '—';
            return <button key={mt.month} type="button" className="ix-cal-month" aria-pressed={mt.month === month} onClick={() => onMonth(mt.month)}
              aria-label={`${mt.month} 净额 ${mt.trades ? show(mt.net, mt.r) : '无交易'}，${mt.trades} 笔，切换日历到该月`}>
              {label} <b className={mt.trades ? toneClass(value) : undefined}>{text}</b>
            </button>;
          })}
        </fieldset>}
        {data && <div className="ix-cal-split">
          <span>守纪 {data.disciplined_days} 天 <b className={toneClass(pick(data.disciplined_net_pnl, data.disciplined_r))}>{data.disciplined_days ? show(data.disciplined_net_pnl, data.disciplined_r) : '—'}</b></span>
          {violated > 0 ? <button type="button" className="ix-f-capsule" aria-pressed={violation.locked}
            title={violation.locked ? '取消锁定违纪日高亮' : '悬停预览、点击锁定：在收益曲线上高亮这些违纪日的交易'}
            onClick={() => violation.onLock(!violation.locked)}
            onPointerEnter={() => violation.onFocus(true)} onPointerLeave={() => violation.onFocus(false)}
            onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) violation.onFocus(true); }} onBlur={() => violation.onFocus(false)}>
            <i className="ix-f-dot" aria-hidden="true">F</i>违纪 {violated} 天 <b className={toneClass(violatedValue)}>{show(data.violated_net_pnl, data.violated_r)}</b>
          </button> : <span>F 违纪 0 天 <b>—</b></span>}
          {violated > 0 && violatedTone === 'positive' && <span className="ix-pill ix-adh-off-plan">含违纪盈利<InfoTip content="违纪交易赚钱会强化坏习惯；复盘仍按违规处理。" /></span>}
          {violated > 0 && violatedTone === 'negative' && <span className="ix-pill ix-adh-off-plan">违纪亏损</span>}
        </div>}
      </div>}

      {loading && !data && <Loading />}
      {data && <table className={`ix-cal-table${loading ? ' ix-busy' : ''}`} aria-label={`${y} 年 ${m} 月交易日历`}>
        <thead>
          <tr>
            {weekdayNames.map((n) => <th key={n} scope="col">{n}</th>)}
            <th scope="col" className="ix-cal-week-h">周汇总</th>
          </tr>
        </thead>
        <tbody>
        {data.weeks.map((week) => {
          const slots: (CalendarDay | null)[] = [null, null, null, null, null];
          let weekend = 0;
          for (const day of week.days) {
            const wd = isoWeekday(day.trading_day);
            if (wd < 5) slots[wd] = day; else weekend += day.trade_count;
          }
          if (slots.every((s) => s === null) && weekend === 0) return null;
          return (
            <tr key={week.week_start}>
              {slots.map((day, i) => {
                if (!day) return <td key={i} className="ix-cal-blank" />;
                if (day.trading_day > today) return <td key={day.trading_day} className="ix-cal-future"><span className="ix-cal-date">{day.trading_day.slice(8)}</span></td>;
                const value = pick(day.net_pnl, day.realized_r);
                const level = intensity(day);
                const has = day.trade_count > 0;
                const violationDay = has && day.grade === 'F';
                const toneName = dayTone(has, violationDay, value);
                const text = has ? show(day.net_pnl, day.realized_r) : '—';
                const short = has ? brief(day.net_pnl, day.realized_r) : '—';
                return (
                  <td key={day.trading_day} className="ix-cal-cell">
                    <button type="button" className={`ix-cal-day ix-cal-${toneName}${has ? '' : ' is-idle'}${day.grade === 'F' ? ' is-violation' : ''}${day.trading_day === selectedDate ? ' is-selected' : ''}`}
                      style={violationDay ? undefined : { '--ix-level': String(0.06 + level * 0.14) } as CSSProperties} // SAFETY: custom property consumed by .ix-cal-day
                      aria-label={`${day.trading_day}${day.trading_day === today ? '（今天）' : ''} 评级 ${day.grade === 'NONE' ? '未评' : day.grade}${day.grade === 'F' ? '（违纪日）' : ''}，${text}，${day.trade_count} 笔交易，打开复盘`}
                      title={has ? text : undefined}
                      onClick={() => onOpenDay(day.trading_day)}>
                      <span className="ix-cal-top"><span className="ix-cal-date">{day.trading_day.slice(8)}{day.trading_day === today && <i className="ix-cal-today" aria-hidden="true">今</i>}</span>
                        {day.grade !== 'NONE' && <GradeBadge grade={day.grade} size="sm" />}</span>
                      <span className={`ix-cal-value ${has ? toneClass(value) : ''}`}>{short}</span>
                      {!has && <span className="ix-cal-count">未交易</span>}
                    </button>
                    {has && <button type="button" className="ix-cal-flow" onClick={() => onOpenDayHistory(day.trading_day)}
                      aria-label={`在交易历史查看 ${day.trading_day} 的 ${day.trade_count} 笔流水`}>
                      <List size={11} aria-hidden="true" />{day.trade_count} 笔
                    </button>}
                  </td>
                );
              })}
              <td className="ix-cal-week">
                <b className={toneClass(pick(week.net_pnl, week.realized_r))} title={week.trade_count ? show(week.net_pnl, week.realized_r) : undefined}>{week.trade_count ? brief(week.net_pnl, week.realized_r) : '—'}</b>
                <small>{week.trade_count} 笔交易{weekend > 0 ? ` · 含周末 ${weekend}` : ''}</small>
              </td>
            </tr>
          );
        })}
        </tbody>
      </table>}
      <div className="ix-cal-legend">
        <span><i className="ix-cal-key is-gain" />守纪盈利</span><span><i className="ix-cal-key is-loss" />亏损</span>
        <span><i className="ix-cal-key is-violation">F</i>违纪</span><span className="ix-legend-spacer" />
        <span>{unit === 'R' ? 'R · 有效样本' : 'USD · 净额'}</span>
      </div>
    </section>
  );
}
