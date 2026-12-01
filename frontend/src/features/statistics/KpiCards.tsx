import { AlertTriangle, ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import type { EquityPoint, OverviewKPIs, Unit } from '../../contracts/types';
import { fmtMoney, fmtPct, fmtRatio, fmtUnit, num, toneClass } from './shared/format';

interface Props {
  kpis: OverviewKPIs; equity: EquityPoint[]; unit: Unit; zen: boolean; onMissingR: () => void;
  /** Drill into History / Analytics carrying the current range, instrument and direction. */
  onDrill: (target: 'history' | 'analytics') => void;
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

function Ring({ value }: { value: number | null }) {
  // Profit factor 1 = half circle; 3+ approaches full.
  const share = value == null ? 0 : Math.max(0, Math.min(1, value / (value + 1)));
  const r = 15, c = 2 * Math.PI * r;
  return (
    <svg className="ix-ring" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r={r} className="ix-ring-track" />
      {value != null && share > 0 && <circle cx="20" cy="20" r={r} className={value >= 1 ? 'ix-ring-pos' : 'ix-ring-neg'}
        strokeDasharray={`${share * c} ${c}`} transform="rotate(-90 20 20)" />}
    </svg>
  );
}

/** Round hairline drill-in mark in the KPI's corner (reference: flat CRM overview). */
function Drill({ onClick, label }: { onClick: () => void; label: string }) {
  return <button type="button" className="kpi-drill" onClick={onClick} aria-label={label} title={label}><ArrowUpRight size={14} aria-hidden="true" /></button>;
}

function Head({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return <header><h2>{title}</h2>{children}</header>;
}

export function KpiCards({ kpis, equity, unit, zen, onMissingR, onDrill }: Props) {
  const decided = kpis.wins + kpis.losses + kpis.break_even;
  const pct = (n: number) => decided ? `${(n / decided) * 100}%` : '0%';
  const spark = equity.map((p) => num(p.actual) ?? 0);
  const pf = num(kpis.profit_factor);
  return (
    <div className="ix-kpis kpi-band">
      <article className="ix-kpi">
        <Head title={<>净盈亏 <span className="ix-kpi-tag">{unit === 'R' ? 'R 倍数' : 'USD'}</span></>}><Drill onClick={() => onDrill('history')} label="去交易历史查看当前区间明细" /></Head>
        <div className="ix-kpi-main">
          <p className={`ix-kpi-value ${toneClass(kpis.net_pnl)}`}>{fmtUnit(kpis.net_pnl, unit, zen)}</p>
          <Sparkline points={spark} className={toneClass(kpis.net_pnl)} />
        </div>
        <p className="ix-kpi-sub">
          最大回撤 <b className="ix-negative">{fmtUnit(kpis.max_drawdown, unit, zen)}</b>
          <span aria-hidden="true">·</span> 有效 R 样本 <b>{kpis.valid_r_count}/{kpis.trade_count}</b>
        </p>
      </article>

      <article className="ix-kpi">
        <Head title={<>胜率 <span className="ix-kpi-tag">不含平保</span></>}><Drill onClick={() => onDrill('analytics')} label="去深度分析看胜率拆解" /></Head>
        <div className="ix-kpi-main"><p className="ix-kpi-value">{fmtPct(kpis.win_rate)}</p></div>
        <div className="ix-winbar" role="img" aria-label={`${kpis.wins} 胜 ${kpis.break_even} 保本 ${kpis.losses} 负`}>
          <span className="ix-winbar-w" style={{ inlineSize: pct(kpis.wins) }} />
          <span className="ix-winbar-b" style={{ inlineSize: pct(kpis.break_even) }} />
          <span className="ix-winbar-l" style={{ inlineSize: pct(kpis.losses) }} />
        </div>
        <p className="ix-kpi-sub">
          <b className="ix-positive">{kpis.wins}胜</b> / <b>{kpis.break_even}保本</b> / <b className="ix-negative">{kpis.losses}负</b>
          <span aria-hidden="true">·</span> 日胜率 <b>{fmtPct(kpis.daily_win_rate)}</b>
        </p>
      </article>

      <article className="ix-kpi">
        <header>
          <h2>实际盈亏比</h2>
          {kpis.missing_r_count > 0 ? <button type="button" className="ix-kpi-alert" onClick={onMissingR}
            title="去交易历史补填初始止损或 R">
            <AlertTriangle size={12} aria-hidden="true" />含 {kpis.missing_r_count} 笔缺 R 单 ({fmtMoney(kpis.missing_r_net_pnl, zen)})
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
        <Head title={<>盈利因子 <span className="ix-quiet">Profit Factor</span></>}><Drill onClick={() => onDrill('analytics')} label="去深度分析看期望值" /></Head>
        <div className="ix-kpi-main">
          <p className={`ix-kpi-value ${pf == null ? '' : pf >= 1 ? 'ix-positive' : 'ix-negative'}`}>{fmtRatio(kpis.profit_factor)}</p>
          <Ring value={pf} />
        </div>
        <p className="ix-kpi-sub">
          期望值 <b className={toneClass(kpis.expectancy)}>{fmtUnit(kpis.expectancy, unit, zen)}</b>/笔
          <span aria-hidden="true">·</span> 日均盈亏比 <b>{kpis.daily_payoff_ratio ? `${fmtRatio(kpis.daily_payoff_ratio)} : 1` : '—'}</b>
        </p>
      </article>
    </div>
  );
}
