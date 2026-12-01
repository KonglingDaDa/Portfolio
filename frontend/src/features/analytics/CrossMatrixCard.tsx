import { InfoTip } from '../../components/ui/InfoTip';
import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { Grid3x3 } from 'lucide-react';
import type { AnalyticsDimension, CrossMatrix2D, CrossMatrixCell, DimensionBreakdown, DimensionBucket } from '../../contracts/types';
import { fmtPct, fmtRatio, fmtUnit, fmtUnitCompact, num, toneClass } from '../statistics/shared/format';
import { bucketDrillParams } from '../statistics/shared/handoff';
import { bucketLabel, dimensionLabel, dimensions } from '../statistics/shared/labels';
import { Empty, ErrorBanner, Loading, Segmented } from '../statistics/shared/ui';

type Heat = 'net' | 'win' | 'pf';
interface Props {
  data: CrossMatrix2D | null; loading: boolean; error: string | null; onRetry: () => void;
  x: AnalyticsDimension; y: AnalyticsDimension; onAxes: (x: AnalyticsDimension, y: AnalyticsDimension) => void; zen: boolean;
  /** Exact per-row / per-column totals (breakdown by the y / x dimension), and the grand total. */
  rowTotals: DimensionBreakdown | null; colTotals: DimensionBreakdown | null; grand: { count: number; net: string } | null;
  onDrill: (params: Record<string, string>) => void;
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

function TotalCell({ bucket, unit, zen, label, onDrill }: { bucket: DimensionBucket | undefined; unit: '$' | 'R'; zen: boolean; label: string; onDrill: () => void }) {
  if (!bucket) return <td className="an-total ix-matrix-empty"><span aria-hidden="true">·</span><span className="ix-visually-hidden">无交易</span></td>;
  return (
    <td className={`an-total${bucket.trade_count < 5 ? ' is-tiny' : ''}`}>
      <button type="button" className="an-cell-btn" onClick={onDrill} aria-label={`查看${label}合计 ${bucket.trade_count} 笔交易`}>
        <b className={toneClass(bucket.net_pnl)}>{fmtUnitCompact(bucket.net_pnl, unit, zen)}</b>
        <span>{fmtPct(bucket.win_rate, 0)} · PF {fmtRatio(bucket.profit_factor, 2)}</span>
        <small aria-label={bucket.trade_count < 5 ? `小样本 ${bucket.trade_count} 笔` : undefined}>{bucket.trade_count < 5 ? `n=${bucket.trade_count}` : `${bucket.trade_count} 笔`}</small>
      </button>
    </td>
  );
}

/** Layer 4: two-dimension heat matrix with exact row/column totals; every cell and header drills into #history. */
export function CrossMatrixCard({ data, loading, error, onRetry, x, y, onAxes, zen, rowTotals, colTotals, grand, onDrill }: Props) {
  const [metric, setMetric] = useState<Heat>('net');
  const lookup = useMemo(() => new Map((data?.cells ?? []).map((c) => [`${c.x}\u0000${c.y}`, c])), [data]);
  const peak = useMemo(() => Math.max(1e-9, ...(data?.cells ?? []).map((c) => Math.abs(num(c.net_pnl) ?? 0))), [data]);
  const unit = data?.unit ?? '$';
  const rows = useMemo(() => new Map((data && rowTotals?.dimension === data.y ? rowTotals.buckets : []).map((b) => [b.key, b])), [data, rowTotals]);
  const cols = useMemo(() => new Map((data && colTotals?.dimension === data.x ? colTotals.buckets : []).map((b) => [b.key, b])), [data, colTotals]);
  const best = useMemo(() => {
    const cells = (data?.cells ?? []).filter((c) => c.trade_count >= 5);
    const sorted = [...cells].sort((a, b) => (num(b.net_pnl) ?? 0) - (num(a.net_pnl) ?? 0));
    return { top: sorted[0], bottom: sorted.at(-1) };
  }, [data]);
  const name = (d: AnalyticsDimension, v: string) => bucketLabel(d, v);
  const cellParams = (cx: string, cy: string) => (data ? { ...bucketDrillParams(data.x, cx), ...bucketDrillParams(data.y, cy) } : {});

  return (
    <section className="ix-card an-card" aria-labelledby="ix-matrix-title">
      <div className="ix-card-head">
        <div>
          <h2 id="ix-matrix-title"><span className="an-layer">L4</span><Grid3x3 size={17} aria-hidden="true" />双维交叉热力矩阵<InfoTip content="每格展示净盈亏、胜率、盈利因子与笔数。点任一格、行头或列头查看对应交易。Setup 为多值，同一笔可落入多格。n < 5 为小样本，置灰且不参与最强/最弱组合评选。" /></h2>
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
          {best.top && <span>最强组合：<button type="button" className="an-inline-drill" onClick={() => onDrill(cellParams(best.top?.x ?? '', best.top?.y ?? ''))}>
            {name(data.y, best.top.y)} × {name(data.x, best.top.x)}</button> <b className={toneClass(best.top.net_pnl)}>{fmtUnit(best.top.net_pnl, unit, zen)}</b>（{best.top.trade_count} 笔）</span>}
          {best.bottom && best.bottom !== best.top && <span>最弱组合：<button type="button" className="an-inline-drill" onClick={() => onDrill(cellParams(best.bottom?.x ?? '', best.bottom?.y ?? ''))}>
            {name(data.y, best.bottom.y)} × {name(data.x, best.bottom.x)}</button> <b className={toneClass(best.bottom.net_pnl)}>{fmtUnit(best.bottom.net_pnl, unit, zen)}</b>（{best.bottom.trade_count} 笔）</span>}
          <span className="ix-quiet">n ≥ 5</span>
        </p>}
        <section className={`ix-table-wrap ix-matrix-wrap${loading ? ' ix-busy' : ''}`} aria-labelledby="ix-matrix-cap">
          <table className="ix-matrix">
            <caption id="ix-matrix-cap" className="ix-visually-hidden">{dimensionLabel[data.y]} × {dimensionLabel[data.x]} 交叉统计，含行列合计</caption>
            <thead><tr>
              <th scope="col" className="ix-matrix-corner">{dimensionLabel[data.y]} \ {dimensionLabel[data.x]}</th>
              {data.x_labels.map((lx) => <th key={lx} scope="col">
                <button type="button" className="an-head-btn" onClick={() => onDrill(bucketDrillParams(data.x, lx))} title={`查看 ${name(data.x, lx)} 的全部交易`}>{name(data.x, lx)}</button></th>)}
              <th scope="col" className="an-total-head">行合计</th>
            </tr></thead>
            <tbody>
              {data.y_labels.map((ly) => <tr key={ly}>
                <th scope="row"><button type="button" className="an-head-btn" onClick={() => onDrill(bucketDrillParams(data.y, ly))} title={`查看 ${name(data.y, ly)} 的全部交易`}>{name(data.y, ly)}</button></th>
                {data.x_labels.map((lx) => {
                  const cell = lookup.get(`${lx}\u0000${ly}`);
                  if (!cell) return <td key={lx} className="ix-matrix-empty"><span aria-hidden="true">·</span><span className="ix-visually-hidden">无交易</span></td>;
                  const h = heatOf(cell, metric, peak);
                  return (
                    <td key={lx} style={{ '--ix-heat': `${Math.round(Math.abs(h) * 46)}%` } as CSSProperties /* SAFETY: custom property read by .ix-matrix td */}
                      className={`${heatClass(h)}${cell.trade_count < 5 ? ' is-tiny' : ''}`}>
                      <button type="button" className="an-cell-btn" onClick={() => onDrill(cellParams(lx, ly))}
                        title={`${name(data.y, ly)} × ${name(data.x, lx)}：${fmtUnit(cell.net_pnl, unit, zen)}，胜率 ${fmtPct(cell.win_rate)}，PF ${fmtRatio(cell.profit_factor)}，${cell.trade_count} 笔`}>
                        <b className={toneClass(cell.net_pnl)}>{fmtUnitCompact(cell.net_pnl, unit, zen)}</b>
                        <span>{fmtPct(cell.win_rate, 0)} · PF {fmtRatio(cell.profit_factor, 2)}</span>
                        <small aria-label={cell.trade_count < 5 ? `小样本 ${cell.trade_count} 笔` : undefined}>{cell.trade_count < 5 ? `n=${cell.trade_count}` : `${cell.trade_count} 笔`}</small>
                      </button>
                    </td>
                  );
                })}
                <TotalCell bucket={rows.get(ly)} unit={unit} zen={zen} label={name(data.y, ly)} onDrill={() => onDrill(bucketDrillParams(data.y, ly))} />
              </tr>)}
            </tbody>
            <tfoot><tr>
              <th scope="row" className="an-total-head">列合计</th>
              {data.x_labels.map((lx) => <TotalCell key={lx} bucket={cols.get(lx)} unit={unit} zen={zen} label={name(data.x, lx)} onDrill={() => onDrill(bucketDrillParams(data.x, lx))} />)}
              <td className="an-total an-grand">{grand ? <button type="button" className="an-cell-btn" onClick={() => onDrill({})} aria-label={`查看全部 ${grand.count} 笔交易`}>
                <b className={toneClass(grand.net)}>{fmtUnitCompact(grand.net, unit, zen)}</b><small>全部 {grand.count} 笔</small></button> : '—'}</td>
            </tr></tfoot>
          </table>
        </section>
      </>}
    </section>
  );
}
