import type { CSSProperties } from 'react';
import { useMemo } from 'react';
import { api } from '../../contracts/api';
import type { AnalyticsDimension, AnalyticsFilter, DimensionBucket } from '../../contracts/types';
import { cmp, parseDec } from './shared/decimal';
import { fmtPct, fmtUnit, num, toneClass } from './shared/format';
import { useApi } from './shared/hooks';
import { bucketLabel } from './shared/labels';
import { Empty, ErrorBanner, Loading } from './shared/ui';

/** The four attribution lenses offered on the overview (the full nine live in #analytics). */
export type AttributionDimension = Extract<AnalyticsDimension, 'SYMBOL' | 'SETUP' | 'TRADE_STYLE' | 'SESSION' | 'CLOSE_OUTCOME'>;
export const attributionOptions: readonly { value: AttributionDimension; label: string }[] = [
  { value: 'SYMBOL', label: '品种' }, { value: 'SETUP', label: '形态' }, { value: 'TRADE_STYLE', label: '风格' }, { value: 'SESSION', label: '时段' },
  { value: 'CLOSE_OUTCOME', label: '平仓结果' },
];
const SMALL_SAMPLE = 5;

/** Best → worst by net P&L; ties keep the larger sample first. */
function byNet(a: DimensionBucket, b: DimensionBucket) {
  const x = parseDec(a.net_pnl), y = parseDec(b.net_pnl);
  return (x && y ? cmp(y, x) : 0) || b.trade_count - a.trade_count;
}

/**
 * 「区间盈亏归因」: the current filter's net P&L grouped by one dimension, as a ranked two-column list. Each row
 * carries count, win rate, net (unit + privacy aware) and a 3 px share bar; clicking drills into #history.
 */
export function AttributionPanel({ query, dimension, zen, onDrill, id, labelledBy }: {
  query: AnalyticsFilter; dimension: AttributionDimension; zen: boolean;
  onDrill: (dimension: AnalyticsDimension, bucket: DimensionBucket) => void; id: string; labelledBy: string;
}) {
  const board = useApi((signal) => api.getBreakdown({ ...query, dimension }, signal), [query, dimension]);
  const data = board.data;
  const shown = data?.dimension ?? dimension;
  const unit = data?.unit ?? query.unit ?? '$';
  const rows = useMemo(() => [...(data?.buckets ?? [])].sort(byNet), [data]);
  const peak = useMemo(() => Math.max(1e-9, ...rows.map((b) => Math.abs(num(b.net_pnl) ?? 0))), [rows]);
  const name = attributionOptions.find((o) => o.value === shown)?.label ?? shown;

  return (
    <div className="ix-attr" id={id} role="tabpanel" aria-labelledby={labelledBy}>
      {board.error && <ErrorBanner message={`盈亏归因读取失败：${board.error}`} onRetry={board.reload} />}
      {board.loading && !data && <Loading />}
      {data && rows.length === 0 && <Empty title="当前筛选下没有可分组的交易">{unit === 'R' ? 'R 模式只统计有效 R 单。' : '换个区间或品种试试。'}</Empty>}
      {rows.length > 0 && <ol className={`ix-attr-list${board.loading ? ' ix-busy' : ''}`} aria-label={`按${name}归因，净盈亏从高到低`}>
        {rows.map((b, i) => {
          const label = bucketLabel(shown, b.key);
          const value = num(b.net_pnl) ?? 0;
          const net = fmtUnit(b.net_pnl, unit, zen);
          const width = `${Math.round((Math.abs(value) / peak) * 1000) / 10}%`;
          return <li key={b.key}>
            <button type="button" className={`ix-attr-row${b.trade_count < SMALL_SAMPLE ? ' is-tiny' : ''}`} onClick={() => onDrill(shown, b)}
              aria-label={`${name} ${label}：${b.trade_count} 笔，胜率 ${fmtPct(b.win_rate)}，净盈亏 ${net}。在交易历史查看明细`}>
              <span className="ix-attr-rank" aria-hidden="true">{i + 1}</span>
              <span className="ix-attr-name" title={label}>{label}</span>
              <span className="ix-attr-meta">{b.trade_count} 笔</span>
              <span className="ix-attr-meta">胜 {fmtPct(b.win_rate, 0)}</span>
              <b className={`ix-attr-net ${toneClass(b.net_pnl)}`}>{net}</b>
              <i className={`ix-attr-bar ${value >= 0 ? 'is-pos' : 'is-neg'}`} aria-hidden="true"
                style={{ '--ix-share': width } as CSSProperties /* SAFETY: custom property read by .ix-attr-bar */} />
            </button>
          </li>;
        })}
      </ol>}
    </div>
  );
}
