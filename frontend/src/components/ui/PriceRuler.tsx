import type { CSSProperties, ReactNode } from 'react';
import type { Decimal, Direction } from '../../contracts/types';
import { cmp, parseDec } from '../../features/statistics/shared/decimal';
import { fmtPrice, fmtR, num } from '../../features/statistics/shared/format';
import './priceRuler.css';

export type RulerPoint = 'stop' | 'mae' | 'entry' | 'exit' | 'mfe' | 'target';
type Lane = 'top' | 'bottom';

const points: readonly { key: RulerPoint; label: string; lane: Lane }[] = [
  { key: 'stop', label: '止损', lane: 'top' },
  { key: 'entry', label: '入场', lane: 'top' },
  { key: 'target', label: '目标', lane: 'top' },
  { key: 'mae', label: 'MAE', lane: 'bottom' },
  { key: 'exit', label: '出场', lane: 'bottom' },
  { key: 'mfe', label: 'MFE', lane: 'bottom' },
];

export type RulerPrices = Partial<Record<RulerPoint, Decimal | null | undefined>>;

/** Direction sanity of the six prices, compared exactly. Empty when consistent or incomplete. */
export function priceRulerIssues(direction: Direction | null, prices: RulerPrices): { key: RulerPoint; text: string }[] {
  const entry = parseDec(prices.entry);
  if (!direction || !entry) return [];
  const long = direction === 'LONG';
  const side = (key: RulerPoint) => { const d = parseDec(prices[key]); return d ? cmp(d, entry) * (long ? 1 : -1) : null; };
  const out: { key: RulerPoint; text: string }[] = [];
  const dirText = long ? '做多' : '做空';
  if ((side('stop') ?? -1) >= 0) out.push({ key: 'stop', text: `止损价应在入场价${long ? '下方' : '上方'}（当前方向：${dirText}）。` });
  if ((side('target') ?? 1) <= 0) out.push({ key: 'target', text: `目标价应在入场价${long ? '上方' : '下方'}（当前方向：${dirText}）。` });
  if ((side('mae') ?? 0) > 0) out.push({ key: 'mae', text: `MAE 最大浮亏价应在入场价${long ? '下方或持平' : '上方或持平'}。` });
  if ((side('mfe') ?? 0) < 0) out.push({ key: 'mfe', text: `MFE 最大浮盈价应在入场价${long ? '上方或持平' : '下方或持平'}。` });
  const exit = parseDec(prices.exit), mfe = parseDec(prices.mfe), mae = parseDec(prices.mae);
  if (exit && mfe && cmp(exit, mfe) * (long ? 1 : -1) > 0) out.push({ key: 'exit', text: '出场价超出了 MFE 最大浮盈价，请核对 MFE。' });
  if (exit && mae && cmp(exit, mae) * (long ? 1 : -1) < 0) out.push({ key: 'exit', text: '出场价比 MAE 最大浮亏价更不利，请核对 MAE。' });
  return out;
}

/**
 * Proportional price ruler: Stop — MAE — Entry — Exit — MFE — Target on one axis. Left is always the adverse
 * side and right the favourable side, so a short trade reads the same way as a long one.
 */
export function PriceRuler({ direction, prices, r, zen = false, showIssues = true, caption, size = 'md' }: {
  direction: Direction | null; prices: RulerPrices; r?: Partial<Record<RulerPoint, Decimal | null>>;
  zen?: boolean; showIssues?: boolean; caption?: ReactNode; size?: 'sm' | 'md';
}) {
  const present = points.flatMap((p) => {
    // Only well-formed decimals are plotted; an empty field is "not set", never zero.
    const raw = prices[p.key] ?? null;
    const value = parseDec(raw) ? num(raw) : null;
    return value === null ? [] : [{ ...p, value, raw }];
  });
  const entry = present.find((p) => p.key === 'entry');
  const issues = priceRulerIssues(direction, prices);
  if (!entry || present.length < 2) {
    return <div className={`pr pr-${size} is-empty`}><p>填写入场价与止损 / 出场 / 目标价后，这里实时绘制价格位置标尺。</p></div>;
  }
  const values = present.map((p) => p.value);
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || Math.abs(entry.value) * 0.002 || 1;
  const pad = span * 0.07;
  const flip = direction === 'SHORT';
  const pos = (value: number) => {
    const t = ((value - (lo - pad)) / (span + pad * 2)) * 100;
    return flip ? 100 - t : t;
  };
  const at = (key: RulerPoint) => { const p = present.find((x) => x.key === key); return p ? pos(p.value) : null; };
  const segment = (a: number | null, b: number | null) => (a === null || b === null ? null : { start: Math.min(a, b), end: Math.max(a, b) });
  const risk = segment(at('stop'), at('entry'));
  const reward = segment(at('entry'), at('target'));
  const excursion = segment(at('mae'), at('mfe'));
  const move = segment(at('entry'), at('exit'));
  const exitPos = at('exit');
  const entryPos = pos(entry.value);
  const moveTone = exitPos === null ? '' : exitPos >= entryPos ? 'is-gain' : 'is-loss';
  const bad = new Set(issues.map((i) => i.key));

  // Stagger labels that would collide inside the same lane.
  const lanes: Record<Lane, { key: RulerPoint; at: number }[]> = { top: [], bottom: [] };
  const level = new Map<RulerPoint, number>();
  for (const p of [...present].sort((a, b) => pos(a.value) - pos(b.value))) {
    const lane = lanes[p.lane];
    const prev = lane.at(-1);
    const x = pos(p.value);
    level.set(p.key, prev && x - prev.at < 14 ? ((level.get(prev.key) ?? 0) + 1) % 2 : 0);
    lane.push({ key: p.key, at: x });
  }
  const style = (start: number, end: number) => ({ insetInlineStart: `${start}%`, inlineSize: `${Math.max(end - start, 0.4)}%` } as CSSProperties);
  // Each side of the rail is as tall as the label lanes it actually uses (none, one, or two staggered).
  const sideHeight = (lane: Lane) => {
    const used = present.filter((p) => p.lane === lane).map((p) => level.get(p.key) ?? 0);
    if (used.length === 0) return '.9rem';
    return used.includes(1) ? 'calc(var(--pr-gap) + var(--pr-lane) * 2)' : 'calc(var(--pr-gap) + var(--pr-lane))';
  };
  const trackStyle = { '--pr-top': sideHeight('top'), '--pr-bottom': sideHeight('bottom') } as CSSProperties; // SAFETY: custom properties read by .pr-track

  return (
    <figure className={`pr pr-${size}`} aria-label="价格位置标尺">
      <div className="pr-axis-note" aria-hidden="true"><span>不利</span><span>{flip ? '做空 · 价格向右降低' : direction === 'LONG' ? '做多 · 价格向右升高' : '价格'}</span><span>有利</span></div>
      <div className="pr-track" style={trackStyle}>
        <span className="pr-rail" aria-hidden="true" />
        {risk && <span className="pr-zone is-risk" style={style(risk.start, risk.end)} aria-hidden="true" />}
        {reward && <span className="pr-zone is-reward" style={style(reward.start, reward.end)} aria-hidden="true" />}
        {excursion && <span className="pr-excursion" style={style(excursion.start, excursion.end)} aria-hidden="true" />}
        {move && <span className={`pr-move ${moveTone}`} style={style(move.start, move.end)} aria-hidden="true" />}
        {[...present].sort((a, b) => pos(a.value) - pos(b.value)).map((p) => {
          const x = pos(p.value);
          const edge = x < 10 ? ' is-start' : x > 90 ? ' is-end' : '';
          return (
            <span key={p.key} className={`pr-mark pr-${p.key} is-${p.lane} lvl-${level.get(p.key) ?? 0}${bad.has(p.key) ? ' is-bad' : ''}${edge}`}
              style={{ insetInlineStart: `${x}%` } as CSSProperties}>
              <span className="pr-dot" aria-hidden="true" />
              <span className="pr-label">
                <b>{p.label}</b>
                <span className="pr-price">{fmtPrice(p.raw, zen)}</span>
                {r?.[p.key] != null && <small>{fmtR(r[p.key])}</small>}
              </span>
            </span>
          );
        })}
      </div>
      {caption && <figcaption className="pr-caption">{caption}</figcaption>}
      {showIssues && issues.length > 0 && <ul className="pr-issues" role="alert">{issues.map((i) => <li key={`${i.key}-${i.text}`}>{i.text}</li>)}</ul>}
    </figure>
  );
}
