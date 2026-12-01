import { AlertTriangle, ArrowUpRight, Flame, Scale, Sigma } from 'lucide-react';
import type { OverviewKPIs, StreakSummary, TiltSummary, Unit } from '../../contracts/types';
import { abs, div, fromInt, neg, parseDec, toFixed } from '../statistics/shared/decimal';
import { fmtPct, fmtR, fmtRatio, fmtUnit, num, tone, toneClass } from '../statistics/shared/format';
import { Empty, ErrorBanner, Loading } from '../statistics/shared/ui';

const share = (n: number, total: number) => (total > 0 ? toFixed(div(fromInt(n * 100), fromInt(total), 4) ?? fromInt(0), 1) : null);

/** Realized R ÷ MFE R for trades that ran ≥ 1R. Above 100% the recorded MFE is smaller than the result. */
function captureMessage(ratio: number, pct: string) {
  if (ratio > 1) return `浮盈 ≥ 1R 的单子平均捕获 ${pct}%：实际 R 高于记录的 MFE，多半是加仓或 MFE 价位填得偏小，建议核对。`;
  if (ratio < 0.5) return `浮盈 ≥ 1R 的单子平均只拿到浮盈的 ${pct}%，离场偏早或回吐偏多。`;
  return `浮盈 ≥ 1R 的单子平均拿到浮盈的 ${pct}%，利润留存良好。`;
}

/** Layer 1A: expectancy decomposed into hit-rate × average win − loss-rate × average loss, plus streaks and MFE capture. */
export function ExpectancyCard({ kpis, unit, streaks, loading, error, onRetry, zen }: {
  kpis: OverviewKPIs | null; unit: Unit; streaks: StreakSummary | null; loading: boolean; error: string | null; onRetry: () => void; zen: boolean;
}) {
  const n = kpis?.trade_count ?? 0;
  const pw = kpis ? share(kpis.wins, n) : null, pl = kpis ? share(kpis.losses, n) : null;
  const avgLoss = parseDec(kpis?.avg_loss);
  const lossMagnitude = avgLoss ? toFixed(abs(avgLoss), 6) : null;
  const capture = parseDec(streaks?.avg_capture_ratio);
  const capturePct = capture ? toFixed({ v: capture.v * 100n, s: capture.s }, 0) : null;
  const current = streaks?.current_streak ?? 0;
  return (
    <section className="ix-card an-card" aria-labelledby="an-exp-title">
      <div className="ix-card-head">
        <div>
          <h2 id="an-exp-title"><span className="an-layer">L1</span><Sigma size={17} aria-hidden="true" />期望值引擎</h2>
          <p className="ix-card-sub">E = 胜笔占比 × 平均盈利 − 亏笔占比 × 平均亏损（持平单计入分母）</p>
        </div>
      </div>
      {error && <ErrorBanner message={`期望值读取失败：${error}`} onRetry={onRetry} />}
      {loading && !kpis && <Loading />}
      {kpis && n === 0 && <Empty title="当前筛选下没有已平仓交易" />}
      {kpis && n > 0 && <div className={loading ? 'ix-busy' : undefined}>
        <p className="an-formula" aria-label="期望值拆解公式">
          <span className="an-term"><small>胜 {kpis.wins}/{n}</small><b>{fmtPct(pw)}</b></span>
          <span className="an-op" aria-hidden="true">×</span>
          <span className="an-term"><small>平均盈利</small><b className="ix-positive">{fmtUnit(kpis.avg_win, unit, zen)}</b></span>
          <span className="an-op" aria-hidden="true">−</span>
          <span className="an-term"><small>亏 {kpis.losses}/{n}</small><b>{fmtPct(pl)}</b></span>
          <span className="an-op" aria-hidden="true">×</span>
          <span className="an-term"><small>平均亏损</small><b className="ix-negative">{lossMagnitude ? fmtUnit(lossMagnitude, unit, zen).replace('+', '') : '—'}</b></span>
          <span className="an-op" aria-hidden="true">=</span>
          <span className="an-term is-result"><small>每笔期望</small><b className={toneClass(kpis.expectancy)}>{fmtUnit(kpis.expectancy, unit, zen)}</b></span>
        </p>
        <dl className="an-stats">
          <div><dt>胜率（不含持平）</dt><dd>{fmtPct(kpis.win_rate)}</dd></div>
          <div><dt>盈亏比</dt><dd>{fmtRatio(kpis.payoff_ratio)}</dd></div>
          <div><dt>盈利因子 PF</dt><dd>{fmtRatio(kpis.profit_factor)}</dd></div>
          <div><dt>最长连胜</dt><dd className="ix-positive">{streaks?.max_win_streak ?? '—'} 笔</dd></div>
          <div><dt>最长连亏</dt><dd className="ix-negative">{streaks?.max_loss_streak ?? '—'} 笔</dd></div>
          <div><dt>当前连续</dt><dd className={current > 0 ? 'ix-positive' : current < 0 ? 'ix-negative' : ''}>
            {current === 0 ? '—' : `${current > 0 ? '连胜' : '连亏'} ${Math.abs(current)}`}</dd></div>
          <div><dt>平均 MAE / MFE</dt><dd>{streaks?.avg_mae_r ? fmtR(toFixed(neg(parseDec(streaks.avg_mae_r) ?? fromInt(0)), 4)) : '—'} / {fmtR(streaks?.avg_mfe_r)}</dd></div>
          <div><dt>MFE 捕获率</dt><dd className={capture && num(streaks?.avg_capture_ratio) !== null && (num(streaks?.avg_capture_ratio) ?? 0) < 0.5 ? 'ix-warn-text' : ''}>
            {capturePct ? `${capturePct}%` : '—'}</dd></div>
        </dl>
        {capturePct && <p className="an-note"><Flame size={13} aria-hidden="true" />{captureMessage(num(streaks?.avg_capture_ratio) ?? 0, capturePct)}</p>}
        {unit === 'R' && kpis.missing_r_count > 0 && <p className="an-note">R 模式已排除 {kpis.missing_r_count} 笔缺 R 单。</p>}
      </div>}
    </section>
  );
}

function tiltMessage(tilt: TiltSummary, zen: boolean) {
  if (tilt.on_plan_trade_count + tilt.off_plan_trade_count === 0) return '尚无评级样本：录单时选择计划遵守度或评级即可看到对比。';
  const offTone = tone(tilt.off_plan_pnl);
  if (offTone === 'positive') return '违纪交易本期净盈利——运气会强化坏习惯，复盘时仍应按违规处理。';
  if (offTone === 'negative') return `若这些违纪单不做，本区间可少亏 ${fmtUnit(tilt.tilt_cost, tilt.unit, zen).replace('+', '')}。`;
  return '本区间违纪交易盈亏持平。';
}

/** Layer 1B: on-plan vs off-plan; both sides drill into #history?tilt=…. */
export function TiltCard({ tilt, loading, error, onRetry, zen, onDrill }: {
  tilt: TiltSummary | null; loading: boolean; error: string | null; onRetry: () => void; zen: boolean; onDrill: (tilt: 'ON_PLAN' | 'OFF_PLAN') => void;
}) {
  return (
    <section className="ix-card an-card ix-tilt" aria-labelledby="ix-tilt-title">
      <div className="ix-card-head">
        <div>
          <h2 id="ix-tilt-title"><span className="an-layer">L1</span><Scale size={17} aria-hidden="true" />违纪代价 Tilt Cost</h2>
          <p className="ix-card-sub">违纪 = F 级或「没按计划」；守纪 = 按计划或 A/B/C 级{tilt ? `；免评 ${tilt.unrated_trade_count} 笔不计入` : ''}。点任一侧直达对应交易。</p>
        </div>
      </div>
      {error && <ErrorBanner message={`违纪统计读取失败：${error}`} onRetry={onRetry} />}
      {loading && !tilt && <Loading />}
      {tilt && <TiltBody tilt={tilt} zen={zen} onDrill={onDrill} busy={loading} />}
    </section>
  );
}

function TiltBody({ tilt, zen, onDrill, busy }: { tilt: TiltSummary; zen: boolean; onDrill: (tilt: 'ON_PLAN' | 'OFF_PLAN') => void; busy: boolean }) {
  const u = tilt.unit;
  const on = Math.abs(num(tilt.on_plan_pnl) ?? 0), off = Math.abs(num(tilt.off_plan_pnl) ?? 0);
  const ratio = on + off > 0 ? (on / (on + off)) * 100 : 50;
  const cost = parseDec(tilt.tilt_cost);
  const signedCost = cost ? toFixed(neg(cost), 6) : null;
  const warn = tone(tilt.off_plan_pnl) === 'positive';
  return (
    <div className={`ix-tilt-body${busy ? ' ix-busy' : ''}`}>
      <button type="button" className="ix-tilt-side ix-tilt-on" onClick={() => onDrill('ON_PLAN')} disabled={tilt.on_plan_trade_count === 0}>
        <span>守纪 · {tilt.on_plan_trade_count} 笔 <ArrowUpRight size={13} aria-hidden="true" /></span>
        <b className={toneClass(tilt.on_plan_pnl)}>{fmtUnit(tilt.on_plan_pnl, u, zen)}</b>
      </button>
      <div className="ix-tilt-mid">
        <div className="ix-tilt-cost"><span>违纪代价</span><b className={toneClass(signedCost)}>{fmtUnit(signedCost, u, zen)}</b></div>
        <div className="ix-tilt-bar" role="img" aria-label={`守纪与违纪盈亏绝对值占比 ${ratio.toFixed(0)}% 比 ${(100 - ratio).toFixed(0)}%`}>
          <span className="is-on" style={{ inlineSize: `${ratio}%` }} /><span className="is-off" style={{ inlineSize: `${100 - ratio}%` }} />
        </div>
        <p className={`ix-quiet ix-tilt-msg${warn ? ' is-warn' : ''}`}>{warn && <AlertTriangle size={14} aria-hidden="true" />}{tiltMessage(tilt, zen)}</p>
      </div>
      <button type="button" className="ix-tilt-side ix-tilt-off" onClick={() => onDrill('OFF_PLAN')} disabled={tilt.off_plan_trade_count === 0}>
        <span>违纪 · {tilt.off_plan_trade_count} 笔 <ArrowUpRight size={13} aria-hidden="true" /></span>
        <b className={toneClass(tilt.off_plan_pnl)}>{fmtUnit(tilt.off_plan_pnl, u, zen)}</b>
      </button>
    </div>
  );
}
