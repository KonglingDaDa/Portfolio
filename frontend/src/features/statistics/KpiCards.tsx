import { AlertTriangle, ArrowUpRight } from 'lucide-react';
import { InfoTip } from '../../components/ui/InfoTip';
import type { ReactNode } from 'react';
import type { Decimal, EquityPoint, OverviewKPIs, Unit } from '../../contracts/types';
import { add, div, fromInt, parseDec, sign, sub, toFixed } from './shared/decimal';
import { fmtMoney, fmtPct, fmtR, fmtRatio, fmtUnit, fmtUnitCompact, MINUS, num, toneClass } from './shared/format';

/** The equal-length period right before the current range, for the net P&L comparison chip. */
export interface PreviousPeriod { label: string; from: string; to: string; kpis: OverviewKPIs }

interface Props {
  kpis: OverviewKPIs; equity: EquityPoint[]; unit: Unit; zen: boolean; onMissingR: () => void;
  /** Drill into History / Analytics carrying the current range, instrument and direction. */
  onDrill: (target: 'history' | 'analytics') => void;
  /** Null for the all-time range or while the previous period loads. */
  previous: PreviousPeriod | null;
  /** Rolling 20-trade expectancy (R) of the latest Last-R bar, when loaded. */
  recentExpectancy: Decimal | null;
}

function Sparkline({ points, className }: { points: number[]; className: string }) {
  if (points.length < 2) return null;
  const w = 120, h = 34;
  const min = Math.min(0, ...points), max = Math.max(0, ...points);
  const span = max - min || 1;
  const coords = points.map((p, i) => `${(i / (points.length - 1)) * w},${h - ((p - min) / span) * (h - 4) - 2}`).join(' ');
  const zeroY = h - ((0 - min) / span) * (h - 4) - 2;
  return (
    <svg className={`ix-spark ${className}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <line x1="0" x2={w} y1={zeroY} y2={zeroY} className="ix-spark-zero" />
      <polyline points={coords} fill="none" stroke="currentColor" strokeWidth="1.7" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

function ProfitFactorBar({ value }: { value: number | null }) {
  const width = value == null ? 0 : Math.min(100, Math.max(0, value / 3 * 100));
  return <div className="ix-pf-bullet" role="img" aria-label={`盈利因子 ${value ?? '无样本'}；1.0 盈亏平衡，2.0 优秀；量程 0 至 3`}>
    <div className="ix-pf-track">
      {value != null && <span className={value >= 1 ? 'is-pos' : 'is-neg'} style={{ inlineSize: `${width}%` }} />}
      <i className="ix-pf-tick is-even" /><i className="ix-pf-tick is-good" />
    </div>
    <div className="ix-pf-labels"><span>1.0</span><span>2.0</span></div>
  </div>;
}

/** Round hairline drill-in mark in the KPI's corner (reference: flat CRM overview). */
function Drill({ onClick, label }: { onClick: () => void; label: string }) {
  return <button type="button" className="kpi-drill" onClick={onClick} aria-label={label} title={label}><ArrowUpRight size={14} aria-hidden="true" /></button>;
}

function Head({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return <header><h2>{title}</h2>{children}</header>;
}

/** Profit factor colour: above break-even (1.0) green, below red, none when undefined. */
function pfTone(pf: number | null) {
  if (pf == null) return '';
  return pf >= 1 ? 'ix-positive' : 'ix-negative';
}

const signedPct = (value: string) => {
  const d = parseDec(value);
  const text = fmtPct(value).replace('-', MINUS);
  return d && sign(d) > 0 ? `+${text}` : text;
};

/** Break-even win rate for the realised payoff: 1 / (1 + payoff); the cushion is win rate minus it (percentage points). */
function breakEvenRate(kpis: OverviewKPIs) {
  const payoff = parseDec(kpis.payoff_ratio);
  if (!payoff || sign(payoff) <= 0) return null;
  const be = div(fromInt(100), add(fromInt(1), payoff), 6);
  if (!be) return null;
  const win = parseDec(kpis.win_rate);
  return { be: toFixed(be, 6), cushion: win ? toFixed(sub(win, be), 6) : null };
}

/** Net P&L versus the previous equal-length period; a quiet trade count when there is nothing to compare. */
function PeriodChip({ kpis, previous, unit, zen }: { kpis: OverviewKPIs; previous: PreviousPeriod | null; unit: Unit; zen: boolean }) {
  const now = parseDec(kpis.net_pnl), before = previous ? parseDec(previous.kpis.net_pnl) : null;
  if (!previous || previous.kpis.trade_count === 0 || !now || !before) return <span className="ix-kpi-tag">{kpis.trade_count} 笔</span>;
  const delta = toFixed(sub(now, before), 6);
  // A tiny base never shouts: under 5 trades the change stays grey.
  const tiny = previous.kpis.trade_count < 5;
  const title = `对比 ${previous.from} 至 ${previous.to}：净盈亏 ${fmtUnit(previous.kpis.net_pnl, unit, zen)} · ${previous.kpis.trade_count} 笔`;
  return <span className={`ix-kpi-delta ${tiny ? 'ix-neutral' : toneClass(delta)}`} title={title}>
    {previous.label} {fmtUnitCompact(delta, unit, zen)}
  </span>;
}

export function KpiCards({ kpis, equity, unit, zen, onMissingR, onDrill, previous, recentExpectancy }: Props) {
  const decided = kpis.wins + kpis.losses + kpis.break_even;
  const pct = (n: number) => decided ? `${(n / decided) * 100}%` : '0%';
  const spark = equity.map((p) => num(p.actual) ?? 0);
  const pf = num(kpis.profit_factor);
  const be = breakEvenRate(kpis);
  return (
    <div className="ix-kpis kpi-band">
      <article className="ix-kpi">
        <Head title={<>净盈亏 <span className="ix-kpi-tag">{unit === 'R' ? 'R 倍数' : 'USD'}</span><PeriodChip kpis={kpis} previous={previous} unit={unit} zen={zen} /></>}><Drill onClick={() => onDrill('history')} label="去交易历史查看当前区间明细" /></Head>
        <div className="ix-kpi-main">
          <p className={`ix-kpi-value ${toneClass(kpis.net_pnl)}`}>{fmtUnit(kpis.net_pnl, unit, zen)}</p>
          <Sparkline points={spark} className={toneClass(kpis.net_pnl)} />
        </div>
        <p className="ix-kpi-sub">
          最大回撤 <b className="ix-negative">{fmtUnit(kpis.max_drawdown, unit, zen)}</b>
          <span aria-hidden="true">·</span> 有效 R <b>{kpis.valid_r_count}/{kpis.trade_count}</b>
        </p>
      </article>

      <article className="ix-kpi">
        <Head title={<>胜率 <span className="ix-kpi-tag">不含平保</span><InfoTip content="保本胜率 = 1 ÷ (1 + 实际盈亏比)：按当前盈亏比，胜率高于它即为正期望。安全垫 = 实际胜率 − 保本胜率（百分点），越厚越经得起连亏。无盈亏比时显示日胜率。" /></>}><Drill onClick={() => onDrill('analytics')} label="去深度分析看胜率拆解" /></Head>
        <div className="ix-kpi-main"><p className="ix-kpi-value">{fmtPct(kpis.win_rate)}</p></div>
        <div className="ix-winbar" role="img" aria-label={`${kpis.wins} 胜 ${kpis.break_even} 保本 ${kpis.losses} 负`}>
          {kpis.wins > 0 && <span className="ix-winbar-w" style={{ inlineSize: pct(kpis.wins) }} />}
          {kpis.break_even > 0 && <span className="ix-winbar-b" style={{ inlineSize: pct(kpis.break_even) }} />}
          {kpis.losses > 0 && <span className="ix-winbar-l" style={{ inlineSize: pct(kpis.losses) }} />}
        </div>
        <p className="ix-kpi-sub">
          <span><b className="ix-positive">{kpis.wins}胜</b> / {kpis.break_even > 0 && <><b>{kpis.break_even}平保</b> / </>}<b className="ix-negative">{kpis.losses}负</b></span>
          <span aria-hidden="true">·</span>
          {be ? <span>保本 <b>{fmtPct(be.be)}</b>{be.cushion && <span className="ix-kpi-cushion"> (安全垫 <b className={toneClass(be.cushion)}>{signedPct(be.cushion)}</b>)</span>}</span>
            : <span>日胜率 <b>{fmtPct(kpis.daily_win_rate)}</b></span>}
        </p>
      </article>

      <article className="ix-kpi">
        <header>
          <h2>实际盈亏比{kpis.missing_r_count > 0 && <InfoTip content={`含 ${kpis.missing_r_count} 笔缺 R 单，净额 ${fmtMoney(kpis.missing_r_net_pnl, zen)}。点击缺 R 标记可去交易历史补填初始止损或 R。`} />}</h2>
          {kpis.missing_r_count > 0 ? <button type="button" className="ix-kpi-alert" onClick={onMissingR}
            aria-label={`补填 ${kpis.missing_r_count} 笔缺 R 交易`}>
            <AlertTriangle size={12} aria-hidden="true" />缺 R {kpis.missing_r_count}
            <ArrowUpRight size={12} aria-hidden="true" />
          </button> : <Drill onClick={() => onDrill('analytics')} label="去深度分析看盈亏分布" />}
        </header>
        <div className="ix-kpi-main">
          <p className="ix-kpi-value">{kpis.payoff_ratio ? <>{fmtRatio(kpis.payoff_ratio)}<small> : 1</small></> : '—'}</p>
        </div>
        <p className="ix-kpi-sub">
          均盈 <b className="ix-positive">{fmtUnit(kpis.avg_win, unit, zen)}</b> / 均亏 <b className="ix-negative">{fmtUnit(kpis.avg_loss, unit, zen)}</b>
        </p>
      </article>

      <article className="ix-kpi">
        <Head title={<>盈利因子 <InfoTip content="总盈利 ÷ 总亏损绝对值。1.0 为盈亏平衡，2.0 为优秀参考线；条形量程 0–3，超出量程仍显示真实数值。" /></>}><Drill onClick={() => onDrill('analytics')} label="去深度分析看期望值" /></Head>
        <div className="ix-kpi-main">
          <p className={`ix-kpi-value ${pfTone(pf)}`}>{fmtRatio(kpis.profit_factor)}</p>
          <ProfitFactorBar value={pf} />
        </div>
        <p className="ix-kpi-sub">
          期望值 <b className={toneClass(kpis.expectancy)}>{fmtUnit(kpis.expectancy, unit, zen)}</b>/笔
          <span aria-hidden="true">·</span>
          {recentExpectancy == null
            ? <span>日均盈亏比 <b>{kpis.daily_payoff_ratio ? `${fmtRatio(kpis.daily_payoff_ratio)} : 1` : '—'}</b></span>
            : <span title="截至统计区间末的最近 20 笔有效 R 单平均 R（滚动期望值）">近 20 单 <b className={toneClass(recentExpectancy)}>{fmtR(recentExpectancy)}</b></span>}
        </p>
      </article>
    </div>
  );
}
