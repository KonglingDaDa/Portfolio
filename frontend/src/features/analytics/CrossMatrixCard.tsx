import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { Grid3x3 } from 'lucide-react';
import type { AnalyticsDimension, CrossMatrix2D, CrossMatrixCell } from '../../contracts/types';
import { fmtPct, fmtRatio, fmtUnit, fmtUnitCompact, num, toneClass } from '../statistics/shared/format';
import { axisValueLabel, dimensionLabel, dimensions } from '../statistics/shared/labels';
import { Empty, ErrorBanner, Loading, Segmented } from '../statistics/shared/ui';

type Heat = 'net' | 'win' | 'pf';
interface Props {
  data: CrossMatrix2D | null; loading: boolean; error: string | null; onRetry: () => void;
  x: AnalyticsDimension; y: AnalyticsDimension; onAxes: (x: AnalyticsDimension, y: AnalyticsDimension) => void; zen: boolean;
}

/** Signed heat in [-1, 1]: net vs peak magnitude, win rate around 50%, profit factor on a log scale around 1. */
function heatOf(cell: CrossMatrixCell, metric: Heat, peak: number): number {
  if (metric === 'net') return Math.max(-1, Math.min(1, (num(cell.net_pnl) ?? 0) / peak));
  if (metric === 'win') { const w = num(cell.win_rate); return w == null ? 0 : Math.max(-1, Math.min(1, (w - 50) / 35)); }
  const pf = num(cell.profit_factor);
  if (pf == null) return (num(cell.net_pnl) ?? 0) > 0 ? 1 : 0;
  return Math.max(-1, Math.min(1, Math.log2(Math.max(pf, 0.01)) / 2));
}

function heatClass(h: number) {
  if (h > 0.02) return 'is-pos';
  if (h < -0.02) return 'is-neg';
  return '';
}

export function CrossMatrixCard({ data, loading, error, onRetry, x, y, onAxes, zen }: Props) {
  const [metric, setMetric] = useState<Heat>('net');
  const lookup = useMemo(() => new Map((data?.cells ?? []).map((c) => [`${c.x}\u0000${c.y}`, c])), [data]);
  const peak = useMemo(() => Math.max(1e-9, ...(data?.cells ?? []).map((c) => Math.abs(num(c.net_pnl) ?? 0))), [data]);
  const unit = data?.unit ?? '$';
  const best = useMemo(() => {
    const cells = (data?.cells ?? []).filter((c) => c.trade_count >= 3);
    const sorted = [...cells].sort((a, b) => (num(b.net_pnl) ?? 0) - (num(a.net_pnl) ?? 0));
    return { top: sorted[0], bottom: sorted.at(-1) };
  }, [data]);
  const name = (d: AnalyticsDimension, v: string) => axisValueLabel(d, v);

  return (
    <section className="ix-card" aria-labelledby="ix-matrix-title">
      <div className="ix-card-head">
        <div>
          <h2 id="ix-matrix-title"><Grid3x3 size={17} aria-hidden="true" />双维交叉热力矩阵</h2>
          <p className="ix-card-sub">每格：净盈亏 · 胜率 · 盈利因子 · 笔数（Setup 为多值，同一笔可落入多格）</p>
        </div>
        <div className="ix-card-tools">
          <label className="ix-axis-pick"><span>Y 轴</span>
            <select className="ix-select ix-select-compact" value={y} onChange={(e) => onAxes(x, e.target.value as AnalyticsDimension)}>
              {dimensions.map((d) => <option key={d} value={d}>{dimensionLabel[d]}</option>)}
            </select></label>
          <span aria-hidden="true" className="ix-quiet">×</span>
          <label className="ix-axis-pick"><span>X 轴</span>
            <select className="ix-select ix-select-compact" value={x} onChange={(e) => onAxes(e.target.value as AnalyticsDimension, y)}>
              {dimensions.map((d) => <option key={d} value={d}>{dimensionLabel[d]}</option>)}
            </select></label>
          <Segmented<Heat> label="热力依据" size="sm" value={metric} onChange={setMetric} options={[
            { value: 'net', label: '净盈亏' }, { value: 'win', label: '胜率' }, { value: 'pf', label: '盈利因子' }]} />
        </div>
      </div>
      {error && <ErrorBanner message={`交叉矩阵读取失败：${error}`} onRetry={onRetry} />}
      {loading && !data && <Loading />}
      {data && data.cells.length === 0 && <Empty title="当前筛选下没有可分组的交易">{unit === 'R' ? 'R 模式只统计有效 R 单。' : '换个区间或品种试试。'}</Empty>}
      {data && data.cells.length > 0 && <>
        {(best.top || best.bottom) && <p className="ix-matrix-insight">
          {best.top && <span>最强组合：<b>{name(data.y, best.top.y)} × {name(data.x, best.top.x)}</b> <b className={toneClass(best.top.net_pnl)}>{fmtUnit(best.top.net_pnl, unit, zen)}</b>（{best.top.trade_count} 笔）</span>}
          {best.bottom && best.bottom !== best.top && <span>最弱组合：<b>{name(data.y, best.bottom.y)} × {name(data.x, best.bottom.x)}</b> <b className={toneClass(best.bottom.net_pnl)}>{fmtUnit(best.bottom.net_pnl, unit, zen)}</b>（{best.bottom.trade_count} 笔）</span>}
          <span className="ix-quiet">（≥3 笔的格子）</span>
        </p>}
        <section className={`ix-table-wrap ix-matrix-wrap${loading ? ' ix-busy' : ''}`} aria-labelledby="ix-matrix-cap">
          <table className="ix-matrix">
            <caption id="ix-matrix-cap" className="ix-visually-hidden">{dimensionLabel[data.y]} × {dimensionLabel[data.x]} 交叉统计</caption>
            <thead><tr>
              <th scope="col" className="ix-matrix-corner">{dimensionLabel[data.y]} \ {dimensionLabel[data.x]}</th>
              {data.x_labels.map((lx) => <th key={lx} scope="col">{name(data.x, lx)}</th>)}
            </tr></thead>
            <tbody>
              {data.y_labels.map((ly) => <tr key={ly}>
                <th scope="row">{name(data.y, ly)}</th>
                {data.x_labels.map((lx) => {
                  const cell = lookup.get(`${lx}\u0000${ly}`);
                  if (!cell) return <td key={lx} className="ix-matrix-empty"><span aria-hidden="true">·</span><span className="ix-visually-hidden">无交易</span></td>;
                  const h = heatOf(cell, metric, peak);
                  return (
                    <td key={lx} style={{ '--ix-heat': `${Math.round(Math.abs(h) * 46)}%` } as CSSProperties /* SAFETY: custom property read by .ix-matrix td */}
                      className={heatClass(h)}
                      title={`${name(data.y, ly)} × ${name(data.x, lx)}：${fmtUnit(cell.net_pnl, unit, zen)}，胜率 ${fmtPct(cell.win_rate)}，PF ${fmtRatio(cell.profit_factor)}，${cell.trade_count} 笔`}>
                      <b className={toneClass(cell.net_pnl)}>{fmtUnitCompact(cell.net_pnl, unit, zen)}</b>
                      <span>{fmtPct(cell.win_rate, 0)} · PF {fmtRatio(cell.profit_factor, 2)}</span>
                      <small>{cell.trade_count} 笔</small>
                    </td>
                  );
                })}
              </tr>)}
            </tbody>
          </table>
        </section>
      </>}
    </section>
  );
}
