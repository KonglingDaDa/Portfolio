// 30-day close sparkline: plain SVG, one per holdings row; the label carries the % change only.

const signedPct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`;

export function StockSparkline({ closes, symbol, width = 64, height = 20 }: { closes: number[]; symbol: string; width?: number; height?: number }) {
  const values = closes.filter((v) => Number.isFinite(v) && v > 0);
  if (values.length < 2) {
    return <svg className="pf-spark is-empty" width={width} height={height} aria-hidden="true"><line x1="0" x2={width} y1={height / 2} y2={height / 2} /></svg>;
  }
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || 1;
  const step = width / (values.length - 1);
  const points = values.map((v, i) => `${(i * step).toFixed(1)},${(height - 2 - ((v - lo) / span) * (height - 4)).toFixed(1)}`).join(' ');
  const first = values[0] ?? 0, last = values[values.length - 1] ?? 0;
  const change = first > 0 ? ((last - first) / first) * 100 : 0;
  return (
    <svg className={`pf-spark ${change >= 0 ? 'is-up' : 'is-down'}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`}
      role="img" aria-label={`${symbol} 近 ${values.length} 个交易日走势 ${signedPct(change)}`}>
      <polyline points={points} />
      <circle cx={width} cy={height - 2 - ((last - lo) / span) * (height - 4)} r={2} />
    </svg>
  );
}
