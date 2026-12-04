import { InfoTip } from '../../components/ui/InfoTip';
import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { ArrowUpRight, Trophy } from 'lucide-react';
import type { AnalyticsDimension, DimensionBreakdown, DimensionBucket } from '../../contracts/types';
import { cmp, parseDec } from '../statistics/shared/decimal';
import { fmtPct, fmtRatio, fmtUnit, num, toneClass } from '../statistics/shared/format';
import { bucketLabel, dimensionLabel, dimensions } from '../statistics/shared/labels';
import { Empty, ErrorBanner, Loading } from '../statistics/shared/ui';

type SortKey = 'net' | 'exp' | 'win' | 'count';
const sortColumns: { key: SortKey; label: string }[] = [
  { key: 'net', label: '净盈亏' }, { key: 'win', label: '胜率' }, { key: 'exp', label: '期望值 / 笔' }, { key: 'count', label: '笔数' },
];
const dimensionOrder: readonly AnalyticsDimension[] = ['SETUP', 'SYMBOL', 'SESSION', 'WEEKDAY', 'HOLD_DURATION', 'MARKET_CYCLE', 'DIRECTION', 'ADHERENCE', 'TRADE_STYLE', 'CLOSE_OUTCOME'];

function compareBuckets(a: DimensionBucket, b: DimensionBucket, key: SortKey): number {
  if (key === 'count') return a.trade_count - b.trade_count;
  const field = key === 'net' ? 'net_pnl' : key === 'exp' ? 'expectancy' : 'win_rate';
  const x = parseDec(a[field]), y = parseDec(b[field]);
  if (x && y) return cmp(x, y);
  if (x) return 1;
  return y ? -1 : 0;
}

/**
 * Layer 2: one-dimension edge / leak leaderboard. Nine dimension pills, sortable columns (button in th +
 * aria-sort), a signed proportional bar and a drill button that opens the bucket's trades in #history.
 */
export function DimensionLeaderboardCard({ data, loading, error, onRetry, dimension, onDimension, zen, onDrill }: {
  data: DimensionBreakdown | null; loading: boolean; error: string | null; onRetry: () => void;
  dimension: AnalyticsDimension; onDimension: (d: AnalyticsDimension) => void; zen: boolean; onDrill: (bucket: DimensionBucket) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'net', desc: true });
  const unit = data?.unit ?? '$';
  const buckets = useMemo(() => {
    const list = [...(data?.buckets ?? [])];
    list.sort((a, b) => (sort.desc ? -1 : 1) * compareBuckets(a, b, sort.key) || b.trade_count - a.trade_count);
    return list;
  }, [data, sort]);
  const peak = useMemo(() => Math.max(1e-9, ...buckets.map((b) => Math.abs(num(b.net_pnl) ?? 0))), [buckets]);
  const toggle = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: true }));
  const shown = data?.dimension === dimension ? dimension : data?.dimension ?? dimension;
  const order = dimensionOrder.filter((d) => dimensions.includes(d));

  return (
    <section className="ix-card an-card" aria-labelledby="an-board-title">
      <div className="ix-card-head">
        <div>
          <h2 id="an-board-title"><span className="an-layer">L2</span><Trophy size={17} aria-hidden="true" />单维优势 / 漏水点排行榜<InfoTip content={`按 ${dimensionLabel[shown]} 分组；右向绿条为贡献、左向红条为漏水。${shown === 'SETUP' ? 'Setup 为多值，同一笔可计入多个 Setup' : '每笔只计入一组'}。n < 5 为小样本，置灰显示。`} /></h2>
        </div>
      </div>
      <div className="an-dims" role="group" aria-label="排行维度">
        {order.map((d) => <button key={d} type="button" className="ix-chip" aria-pressed={d === dimension} onClick={() => onDimension(d)}>{dimensionLabel[d]}</button>)}
      </div>
      {error && <ErrorBanner message={`排行榜读取失败：${error}`} onRetry={onRetry} />}
      {loading && !data && <Loading />}
      {data && buckets.length === 0 && <Empty title="当前筛选下没有可分组的交易">{unit === 'R' ? 'R 模式只统计有效 R 单。' : '换个区间或品种试试。'}</Empty>}
      {data && buckets.length > 0 && <section className={`ix-table-wrap an-board-wrap${loading ? ' ix-busy' : ''}`} aria-labelledby="an-board-cap">
        <table className="ix-table an-board">
          <caption id="an-board-cap" className="ix-visually-hidden">{dimensionLabel[shown]} 排行榜，单位 {unit}</caption>
          <thead><tr>
            <th scope="col">{dimensionLabel[shown]}</th>
            <th scope="col" className="an-bar-col"><span className="ix-visually-hidden">贡献条</span></th>
            {sortColumns.map((c) => <th key={c.key} scope="col" className="ix-num" aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : undefined}>
              <button type="button" className="ix-sort" aria-description="可排序" onClick={() => toggle(c.key)}>{c.label}<span className="ix-sort-icon" aria-hidden="true" /></button>
            </th>)}
            <th scope="col" className="ix-num">PF</th>
            <th scope="col"><span className="ix-visually-hidden">下钻</span></th>
          </tr></thead>
          <tbody>
            {buckets.map((b) => {
              const value = num(b.net_pnl) ?? 0;
              const width = `${Math.round((Math.abs(value) / peak) * 1000) / 20}%`;
              const label = bucketLabel(shown, b.key);
              return <tr key={b.key} className={b.trade_count < 5 ? 'is-tiny' : undefined}>
                <th scope="row" className="an-board-name" title={label}>{label}</th>
                <td className="an-bar-col" aria-hidden="true">
                  <span className={`an-bar ${value >= 0 ? 'is-pos' : 'is-neg'}`} style={{ '--an-w': width } as CSSProperties /* SAFETY: custom property read by .an-bar */}><i /></span>
                </td>
                <td className="ix-num"><b className={toneClass(b.net_pnl)}>{fmtUnit(b.net_pnl, unit, zen)}</b></td>
                <td className="ix-num">{fmtPct(b.win_rate)} <small className="ix-quiet">{b.wins}胜/{b.losses}负</small></td>
                <td className="ix-num"><span className={toneClass(b.expectancy)}>{fmtUnit(b.expectancy, unit, zen)}</span></td>
                <td className="ix-num">{b.trade_count < 5 ? <small className="an-tiny-label" aria-label={`小样本 ${b.trade_count} 笔`}>n={b.trade_count}</small> : b.trade_count}</td>
                <td className="ix-num">{fmtRatio(b.profit_factor)}</td>
                <td><button type="button" className="ix-drill" onClick={() => onDrill(b)}>看 {b.trade_count} 笔<ArrowUpRight size={13} aria-hidden="true" /></button></td>
              </tr>;
            })}
          </tbody>
        </table>
      </section>}
    </section>
  );
}
