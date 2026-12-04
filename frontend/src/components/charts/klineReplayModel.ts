// Pure model behind the K-line trade replay card: no React and no chart engine, so Vitest covers it in node.
// Prices arrive as decimal strings; chart coordinates are the only place they become floats.
// Zen mode (privacy) masks every price in text; percentages, quantities and R multiples stay visible.
import type {
  Decimal, EmaPoint, ExcursionBackfillResult, KlineBar, KlineInterval, KlineQuery, TradeDetail,
} from '../../contracts/types';
import { abs, div, parseDec, round, sign, sub, toFixed, toPlain } from '../../features/statistics/shared/decimal';

export const MASK = '••••';
const MINUS = '−';

export const KLINE_INTERVALS: readonly KlineInterval[] = ['1m', '5m', '15m', '1h', '4h', '1d'];
export const INTERVAL_SECONDS: Readonly<Record<KlineInterval, number>> = {
  '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14_400, '1d': 86_400,
};
export const INTRADAY_INTERVALS: ReadonlySet<KlineInterval> = new Set(['1m', '5m', '15m']);

/** Caller-drawn horizontal level (pending orders, plan levels, support / resistance from the chart agent). */
export type OverlayTone = 'entry' | 'stop' | 'target' | 'neutral' | 'plan-entry' | 'plan-stop' | 'plan-tp1' | 'plan-tp2' | 'support' | 'resistance';
export interface OverlayLine { price: number; label: string; tone: OverlayTone; dashed?: boolean }
export type LineTone = OverlayLine['tone'] | 'exit' | 'excursion';
export interface ReplayPriceLine { id: string; price: number; title: string; tone: LineTone; dashed: boolean }

export type MarkerSide = 'buy' | 'sell';
export type MarkerEmphasis = 'focus' | 'normal' | 'dim';
/** `fill` = an execution; `seq` = a bar sequence number (text only); `direction` = the chart agent's K1 arrow. */
export type MarkerKind = 'fill' | 'seq' | 'direction';
export interface ReplayMarker {
  id: string; tradeId: string; time: number; side: MarkerSide;
  position: 'belowBar' | 'aboveBar'; shape: 'arrowUp' | 'arrowDown' | 'circle'; text: string; emphasis: MarkerEmphasis;
  kind?: MarkerKind;
}

/** Unix seconds of an RFC3339 timestamp, or null when it does not parse. */
export function toUnix(timestamp: string | null | undefined): number | null {
  if (!timestamp) return null;
  const ms = Date.parse(timestamp);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** Start of the interval bucket that contains `unix` (bars open on epoch multiples of their length). */
export function alignToBucket(unix: number, interval: KlineInterval): number {
  const step = INTERVAL_SECONDS[interval];
  return Math.floor(unix / step) * step;
}

/** Index of the last element ≤ value in an ascending list, or -1. */
function lastAtOrBefore(sorted: readonly number[], value: number): number {
  let lo = 0, hi = sorted.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((sorted[mid] ?? Infinity) <= value) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/* ---------- trades → symbols, default interval ---------- */

const byOpen = (a: TradeDetail, b: TradeDetail) => a.opened_at.localeCompare(b.opened_at) || a.id.localeCompare(b.id);

/** Distinct symbols in first-traded order. */
export function tradeSymbols(trades: readonly TradeDetail[]): string[] {
  return [...new Set([...trades].sort(byOpen).map((trade) => trade.symbol).filter(Boolean))];
}

export function tradesForSymbol(trades: readonly TradeDetail[], symbol: string): TradeDetail[] {
  return trades.filter((trade) => trade.symbol === symbol).sort(byOpen);
}

const etDay = (unix: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
  .format(new Date(unix * 1000));

/** True when the position was held across an ET calendar day (swing), which reads better on 1h bars. */
export function crossesDay(trade: TradeDetail): boolean {
  const open = toUnix(trade.opened_at), close = toUnix(trade.closed_at);
  return open !== null && close !== null && etDay(open) !== etDay(close);
}

/** Intraday trades open on 5m; any position held overnight opens on 1h. */
export function defaultInterval(trades: readonly TradeDetail[]): KlineInterval {
  return trades.some(crossesDay) ? '1h' : '5m';
}

/* ---------- execution markers ---------- */

function qtyText(value: Decimal | null | undefined): string {
  const d = parseDec(value);
  return d ? toPlain(abs(d), 4) : '';
}

interface RawMark { id: string; tradeId: string; unix: number; side: MarkerSide; qty: string }

function rawMarks(trade: TradeDetail): RawMark[] {
  if (trade.executions.length > 0) {
    return [...trade.executions].sort((a, b) => a.sort_order - b.sort_order || a.executed_at.localeCompare(b.executed_at))
      .flatMap((leg) => {
        const unix = toUnix(leg.executed_at);
        return unix === null ? [] : [{ id: leg.id, tradeId: trade.id, unix, side: leg.action === 'BUY' ? 'buy' as const : 'sell' as const, qty: qtyText(leg.qty) }];
      });
  }
  // QUICK trade without legs: one open and (when closed) one close at the average fills.
  const openSide: MarkerSide = trade.direction === 'LONG' ? 'buy' : 'sell';
  const closeSide: MarkerSide = openSide === 'buy' ? 'sell' : 'buy';
  const qty = qtyText(trade.total_qty);
  const open = toUnix(trade.opened_at), close = toUnix(trade.closed_at);
  const out: RawMark[] = [];
  if (open !== null) out.push({ id: `${trade.id}:open`, tradeId: trade.id, unix: open, side: openSide, qty });
  if (close !== null) out.push({ id: `${trade.id}:close`, tradeId: trade.id, unix: close, side: closeSide, qty });
  return out;
}

/**
 * Snaps a fill onto the loaded bar that contains it: the last bar opening at or before the fill, as long as the
 * fill lies inside that bar's span (covers 4h/1d bars whose open is not an epoch multiple). Fills before the
 * first bar, past the last bar or inside a data gap are off-chart and return null rather than a misleading bar.
 */
export function snapToBar(unix: number, interval: KlineInterval, barTimes: readonly number[]): number | null {
  const bucket = alignToBucket(unix, interval);
  if (barTimes.length === 0) return bucket;
  const index = lastAtOrBefore(barTimes, unix);
  if (index < 0) return null;
  const time = barTimes[index] ?? null;
  if (time === null) return null;
  const step = INTERVAL_SECONDS[interval];
  return unix - time < step ? time : null;
}

/**
 * Buy arrows below the bar (green), sell arrows above (red), labelled with the quantity ("B 2" / "S 1").
 * With a focused trade the other trades' markers are dimmed. Ascending by time, as the chart requires.
 */
export function buildMarkers(trades: readonly TradeDetail[], interval: KlineInterval, barTimes: readonly number[], focusId: string | null = null): ReplayMarker[] {
  const out: ReplayMarker[] = [];
  for (const trade of trades) {
    let emphasis: MarkerEmphasis = 'normal';
    if (focusId !== null) emphasis = trade.id === focusId ? 'focus' : 'dim';
    for (const mark of rawMarks(trade)) {
      const time = snapToBar(mark.unix, interval, barTimes);
      if (time === null) continue;
      const buy = mark.side === 'buy';
      out.push({
        id: mark.id, tradeId: mark.tradeId, time, side: mark.side, emphasis,
        position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown',
        text: `${buy ? 'B' : 'S'}${mark.qty ? ` ${mark.qty}` : ''}`,
      });
    }
  }
  return out.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
}

/* ---------- privacy-aware text ---------- */

/** Signed R text, e.g. "+1.85R" / "−1.00R". R multiples carry no amount, so they stay visible in zen mode. */
export function rLabel(value: Decimal | null | undefined, negate = false): string | null {
  const d = parseDec(value);
  if (!d) return null;
  const v = negate ? { v: -abs(d).v, s: d.s } : d;
  const s = sign(round(v, 2));
  let prefix = '';
  if (s < 0) prefix = MINUS;
  else if (s > 0) prefix = '+';
  return `${prefix}${toFixed(abs(v), 2)}R`;
}

/** Decimal places to print for a series (from the bar strings), between 2 and 6. */
export function pricePrecision(bars: readonly KlineBar[]): number {
  let places = 2;
  for (const bar of bars.slice(-200)) {
    for (const text of [bar.open, bar.high, bar.low, bar.close]) {
      const dot = text.indexOf('.');
      const frac = dot < 0 ? '' : text.slice(dot + 1).replace(/0+$/, '');
      places = Math.max(places, Math.min(6, frac.length));
    }
  }
  return places;
}

/** Axis / crosshair price formatter for the chart canvas. */
export function chartPriceFormatter(zen: boolean, places: number): (price: number) => string {
  return zen ? () => MASK : (price) => (Number.isFinite(price) ? price.toFixed(places).replace('-', MINUS) : '');
}

/** Decimal price string for HTML text (legend, notices). */
export function priceText(value: Decimal | null | undefined, zen: boolean, places = 2): string {
  const d = parseDec(value);
  if (!d) return '—';
  return zen ? MASK : toFixed(round(d, Math.max(places, 0)), places).replace('-', MINUS);
}

/** Signed percent change between two decimal prices, e.g. "+0.42%"; percentages are not secret. */
export function changePct(from: Decimal | null | undefined, to: Decimal | null | undefined): string | null {
  const a = parseDec(from), b = parseDec(to);
  if (!a || !b || sign(a) === 0) return null;
  const ratio = div(sub(b, a), a, 12);
  if (!ratio) return null;
  const pct = round({ v: ratio.v * 100n, s: ratio.s }, 2);
  const s = sign(pct);
  let prefix = '';
  if (s < 0) prefix = MINUS;
  else if (s > 0) prefix = '+';
  return `${prefix}${toFixed(abs(pct), 2)}%`;
}

/** Volume with k / M suffixes (volume is not a price and stays visible). */
export function volumeText(value: Decimal | null | undefined): string {
  const n = value == null ? NaN : Number(value);
  if (!Number.isFinite(n)) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

/* ---------- price lines ---------- */

const numeric = (value: Decimal | null | undefined) => {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * Horizontal levels of the focused trade plus caller overlays. Titles never contain a price: the axis label
 * carries it (and is hidden in zen mode), so a title is safe to paint in every mode.
 */
export function buildPriceLines(trade: TradeDetail | null, overlays: readonly OverlayLine[] = []): ReplayPriceLine[] {
  const out: ReplayPriceLine[] = [];
  const push = (id: string, value: Decimal | null | undefined, title: string, tone: LineTone, dashed: boolean) => {
    const price = numeric(value);
    if (price !== null) out.push({ id, price, title, tone, dashed });
  };
  if (trade) {
    push('entry', trade.avg_entry_price, '入场', 'entry', false);
    push('exit', trade.avg_exit_price, ['出场', rLabel(trade.realized_r)].filter(Boolean).join(' '), 'exit', false);
    push('stop', trade.initial_stop_price, `SL ${MINUS}1.00R`, 'stop', true);
    push('target', trade.target_price, ['TP', rLabel(trade.planned_r)].filter(Boolean).join(' '), 'target', true);
    push('mae', trade.mae_price, ['MAE', rLabel(trade.mae_r, true)].filter(Boolean).join(' '), 'excursion', true);
    push('mfe', trade.mfe_price, ['MFE', rLabel(trade.mfe_r)].filter(Boolean).join(' '), 'excursion', true);
  }
  overlays.forEach((line, index) => {
    if (Number.isFinite(line.price)) out.push({ id: `overlay:${index}`, price: line.price, title: line.label, tone: line.tone, dashed: line.dashed ?? false });
  });
  return out;
}

/* ---------- series data ---------- */

export interface CandlePoint { time: number; open: number; high: number; low: number; close: number }
export interface ValuePoint { time: number; value: number }
export interface VolumePoint extends ValuePoint { up: boolean }

/** Ascending, de-duplicated (last wins) candles; bars with unparsable prices are dropped. */
export function candleData(bars: readonly KlineBar[]): CandlePoint[] {
  const map = new Map<number, CandlePoint>();
  for (const bar of bars) {
    const open = numeric(bar.open), high = numeric(bar.high), low = numeric(bar.low), close = numeric(bar.close);
    if (open === null || high === null || low === null || close === null || !Number.isFinite(bar.open_time)) continue;
    map.set(bar.open_time, { time: bar.open_time, open, high, low, close });
  }
  return [...map.values()].sort((a, b) => a.time - b.time);
}

export function volumeData(bars: readonly KlineBar[]): VolumePoint[] {
  const map = new Map<number, VolumePoint>();
  for (const bar of bars) {
    const value = numeric(bar.volume);
    if (value === null) continue;
    map.set(bar.open_time, { time: bar.open_time, value, up: (numeric(bar.close) ?? 0) >= (numeric(bar.open) ?? 0) });
  }
  return [...map.values()].sort((a, b) => a.time - b.time);
}

export function emaData(points: readonly EmaPoint[]): ValuePoint[] {
  const map = new Map<number, number>();
  for (const point of points) {
    const value = numeric(point.value);
    if (value !== null) map.set(point.open_time, value);
  }
  return [...map.entries()].sort(([a], [b]) => a - b).map(([time, value]) => ({ time, value }));
}

/* ---------- hover legend ---------- */

export interface LegendModel {
  time: string; open: string; high: string; low: string; close: string;
  change: string | null; up: boolean; volume: string | null; ema: string | null; source: KlineBar['source'];
}

const etFormat = (interval: KlineInterval) => new Intl.DateTimeFormat('zh-CN', interval === '1d'
  ? { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }
  : { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** ET wall-clock label of a bar open, e.g. "12/03 09:35 ET" (date only on daily bars). */
export function barTimeLabel(unix: number, interval: KlineInterval): string {
  return `${etFormat(interval).format(new Date(unix * 1000))}${interval === '1d' ? '' : ' ET'}`;
}

/**
 * Legend of the hovered bar (or the latest when `time` is null). The change is close vs the previous close
 * (vs the open on the first bar). Zen masks O/H/L/C and EMA but keeps the % change and the volume.
 */
export function legendFor(bars: readonly KlineBar[], ema: readonly EmaPoint[], time: number | null, interval: KlineInterval, zen: boolean, places: number): LegendModel | null {
  if (bars.length === 0) return null;
  let index = bars.length - 1;
  if (time !== null) {
    const found = bars.findIndex((bar) => bar.open_time === time);
    if (found < 0) return null;
    index = found;
  }
  const bar = bars[index];
  if (!bar) return null;
  const base = index > 0 ? bars[index - 1]?.close ?? bar.open : bar.open;
  const emaPoint = ema.find((point) => point.open_time === bar.open_time);
  const closeDec = parseDec(bar.close), openDec = parseDec(bar.open);
  return {
    time: barTimeLabel(bar.open_time, interval),
    open: priceText(bar.open, zen, places), high: priceText(bar.high, zen, places),
    low: priceText(bar.low, zen, places), close: priceText(bar.close, zen, places),
    change: changePct(base, bar.close), up: closeDec !== null && openDec !== null && sign(sub(closeDec, openDec)) >= 0,
    volume: bar.volume == null ? null : volumeText(bar.volume),
    ema: emaPoint ? priceText(emaPoint.value, zen, places) : null,
    source: bar.source,
  };
}

/* ---------- windows, queries and focus ---------- */

export interface ReplayScope {
  symbol: string; interval: KlineInterval;
  /** Single-trade mode: the backend derives the window (and symbol) from the trade. */
  tradeId?: string | null;
  tradingDay?: string | null;
  trades: readonly TradeDetail[];
}

/** Time span covering every fill of the trades, as unix seconds; null when none parse. */
export function tradesSpan(trades: readonly TradeDetail[]): { from: number; to: number } | null {
  let from = Infinity, to = -Infinity;
  for (const trade of trades) {
    const stamps = [trade.opened_at, trade.closed_at, ...trade.executions.map((leg) => leg.executed_at)];
    for (const stamp of stamps) {
      const unix = toUnix(stamp);
      if (unix === null) continue;
      from = Math.min(from, unix); to = Math.max(to, unix);
    }
  }
  return Number.isFinite(from) && Number.isFinite(to) ? { from, to } : null;
}

const iso = (unix: number) => new Date(unix * 1000).toISOString().replace('.000Z', 'Z');

/**
 * Read / fetch window. One trade → trade_id; an intraday day view on minute bars → the trading-day session;
 * otherwise (swing positions or ≥ 1h bars) an explicit window padded 60 bars before and 30 after the fills,
 * the same padding the backend uses for trade windows.
 */
export function replayWindow(scope: ReplayScope): Pick<KlineQuery, 'trade_id' | 'trading_day' | 'from_time' | 'to_time'> {
  if (scope.tradeId) return { trade_id: scope.tradeId };
  const minute = INTRADAY_INTERVALS.has(scope.interval);
  if (scope.tradingDay && minute && !scope.trades.some(crossesDay)) return { trading_day: scope.tradingDay };
  const span = tradesSpan(scope.trades);
  if (!span) return scope.tradingDay ? { trading_day: scope.tradingDay } : {};
  const step = INTERVAL_SECONDS[scope.interval];
  return { from_time: iso(alignToBucket(span.from, scope.interval) - 60 * step), to_time: iso(alignToBucket(span.to, scope.interval) + 31 * step) };
}

/** Local-only read: never blocks the page on a public fetch. */
export function replayQuery(scope: ReplayScope): KlineQuery {
  const query: KlineQuery = { interval: scope.interval, auto_fetch: false, ...replayWindow(scope) };
  if (!scope.tradeId) query.symbol = scope.symbol;
  return query;
}

/** Visible range around one trade: its first to last fill, padded by 12 bars (or 15 % of the hold) per side. */
export function focusRange(trade: TradeDetail, interval: KlineInterval): { from: number; to: number } | null {
  const span = tradesSpan([trade]);
  if (!span) return null;
  const step = INTERVAL_SECONDS[interval];
  const pad = Math.max(12 * step, Math.round((span.to - span.from) * 0.15));
  return { from: alignToBucket(span.from, interval) - pad, to: alignToBucket(span.to, interval) + pad };
}

/* ---------- backfill and CSV helpers ---------- */

/** Plain summary of a backfill run; counts and skip reasons only, never prices. */
export function backfillSummary(result: ExcursionBackfillResult): { tone: 'ok' | 'info'; text: string } {
  if (result.updated > 0) {
    const rest = result.skipped > 0 ? `，跳过 ${result.skipped} 笔` : '';
    return { tone: 'ok', text: `已自动精算回填 ${result.updated} 笔交易的 MAE/MFE${rest}。` };
  }
  const reasons = [...new Set(result.items.map((item) => item.skip_reason?.trim()).filter((reason): reason is string => Boolean(reason)))];
  if (result.evaluated === 0) return { tone: 'info', text: '没有需要回填的已平仓交易。' };
  return { tone: 'info', text: `未更新任何交易（共检查 ${result.evaluated} 笔）${reasons.length ? `：${reasons.slice(0, 3).join('；')}` : ''}。` };
}

export const CSV_MAX_BYTES = 16 * 1024 * 1024;
export const CSV_TIME_ZONES = ['America/New_York', 'America/Chicago', 'UTC', 'Europe/London', 'Asia/Shanghai'] as const;

/** Client-side pre-check that mirrors the backend limits; null when the text may be submitted. */
export function csvProblem(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return '请粘贴或选择 OHLCV CSV 文本。';
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > CSV_MAX_BYTES) return `CSV 超过 16 MiB 上限（当前 ${(bytes / 1024 / 1024).toFixed(1)} MiB）。`;
  const lines = trimmed.split(/\r?\n/);
  if (lines.length < 2) return 'CSV 至少需要表头和一行数据。';
  return null;
}

/** Monotonic generation token cancelling in-flight file reads across close, Zen toggle, or manual edits. */
export function createReadGuard() {
  let gen = 0;
  return {
    next: () => ++gen,
    invalidate: () => { gen += 1; },
    isCurrent: (token: number) => token === gen,
  };
}

/* ---------- chart agent: bar sequence numbers, plan / level overlays, K1 direction arrow ---------- */

/** One bar of an agent snapshot: seq 1 = newest closed bar (K1), seq 0 = the forming (unclosed) bar. */
export interface SequencedBar { open_time: number; seq: number; closed: boolean }

/** Restrained "#1, #3, #5…" labels above odd closed bars (text only, the host draws no shape for them). */
export function sequenceMarkers(bars: readonly SequencedBar[]): ReplayMarker[] {
  return bars
    .filter((bar) => bar.closed && bar.seq > 0 && bar.seq % 2 === 1)
    .map((bar): ReplayMarker => ({
      id: `seq:${bar.seq}`, tradeId: '', time: bar.open_time, side: 'buy', position: 'aboveBar', shape: 'circle',
      text: `#${bar.seq}`, emphasis: 'dim', kind: 'seq',
    }))
    .sort((a, b) => a.time - b.time);
}

/** True when the snapshot carries a still-forming bar (shown as 「实时未收盘」 in the legend). */
export function hasFormingBar(bars: readonly SequencedBar[]): boolean {
  return bars.some((bar) => !bar.closed || bar.seq === 0);
}

/** Long ▲ below / short ▼ above the newest closed bar K1; null without a direction or a K1. */
export function directionMarker(bars: readonly SequencedBar[], direction: 'LONG' | 'SHORT' | null | undefined): ReplayMarker | null {
  const k1 = bars.find((bar) => bar.closed && bar.seq === 1);
  if (!k1 || !direction) return null;
  const long = direction === 'LONG';
  return {
    id: `dir:${direction}`, tradeId: '', time: k1.open_time, side: long ? 'buy' : 'sell', position: long ? 'belowBar' : 'aboveBar',
    shape: long ? 'arrowUp' : 'arrowDown', text: long ? '▲ 做多' : '▼ 做空', emphasis: 'focus', kind: 'direction',
  };
}

/** Markers merged in the ascending time order the chart requires. */
export function mergeMarkers(...groups: readonly (readonly ReplayMarker[])[]): ReplayMarker[] {
  return groups.flat().sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
}

const finite = (value: Decimal | null | undefined) => {
  const n = value == null ? NaN : Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * The level closest to `reference` on its side: highest support at or below it, lowest resistance at or above it.
 * When no level lies on the expected side the nearest one overall is used. Null for an empty list.
 */
export function nearestLevel(levels: readonly Decimal[], reference: number | null, side: 'support' | 'resistance'): Decimal | null {
  const parsed = levels.map((text) => ({ text, value: finite(text) })).filter((l): l is { text: Decimal; value: number } => l.value !== null);
  if (parsed.length === 0) return null;
  if (reference === null) return parsed[0]?.text ?? null;
  const onSide = parsed.filter((l) => (side === 'support' ? l.value <= reference : l.value >= reference));
  const pool = onSide.length > 0 ? onSide : parsed;
  return pool.reduce((best, l) => (Math.abs(l.value - reference) < Math.abs(best.value - reference) ? l : best)).text;
}

/** Plan + levels of one agent decision, as decimal strings (straight from the run DTO). */
export interface AgentPlanLevels {
  entry?: Decimal | null; stop?: Decimal | null; tp1?: Decimal | null; tp2?: Decimal | null;
  supports?: readonly Decimal[]; resistances?: readonly Decimal[];
  /** The plan was carried over from the previous run (stage 1 short-circuit) and is labelled 「(延续)」. */
  carried?: boolean;
}

/**
 * Dashed semantic lines for the chart agent: Entry (dodger blue), SL (crimson), TP1 (emerald), TP2 (light green),
 * plus support S1 (nearest to `referencePrice`, the same pick as the 「最近支撑」 summary cell) and S2 (outermost,
 * lowest) and resistance R1 (nearest) / R2 (outermost, highest). S2 / R2 are only drawn when they differ from S1 / R1.
 * Titles carry no price, so they are safe in privacy mode; the host hides the axis labels there.
 */
export function agentOverlayLines(plan: AgentPlanLevels, referencePrice: number | null = null): OverlayLine[] {
  const tail = plan.carried ? ' (延续)' : '';
  const out: OverlayLine[] = [];
  const push = (value: Decimal | null | undefined, label: string, tone: OverlayTone) => {
    const price = finite(value);
    if (price !== null) out.push({ price, label: `${label}${tail}`, tone, dashed: true });
  };
  push(plan.entry, 'Entry', 'plan-entry');
  push(plan.stop, 'SL', 'plan-stop');
  push(plan.tp1, 'TP1', 'plan-tp1');
  push(plan.tp2, 'TP2', 'plan-tp2');
  const reference = referencePrice !== null && Number.isFinite(referencePrice) ? referencePrice : null;
  const levelPair = (levels: readonly Decimal[] | undefined, side: 'support' | 'resistance') => {
    const values = (levels ?? []).map(finite).filter((v): v is number => v !== null);
    if (values.length === 0) return;
    const near = finite(nearestLevel(levels ?? [], reference, side));
    const outer = side === 'support' ? Math.min(...values) : Math.max(...values);
    const [name, tag] = side === 'support' ? ['支撑', 'S'] : ['阻力', 'R'];
    const first = near ?? outer;
    out.push({ price: first, label: `${name} ${tag}1`, tone: side, dashed: true });
    if (outer !== first) out.push({ price: outer, label: `${name} ${tag}2`, tone: side, dashed: true });
  };
  levelPair(plan.supports, 'support');
  levelPair(plan.resistances, 'resistance');
  return out;
}

/**
 * Visible window for a bar-number focus (K`fromSeq`..K`toSeq`, either order) on an agent series: the open times of
 * the matching closed bars plus `pad` bars of context on each side. Null when none of the bars is on the chart.
 */
export function barFocusWindow(bars: readonly SequencedBar[], fromSeq: number, toSeq: number, pad = 6): { from: number; to: number; times: number[] } | null {
  const lo = Math.min(fromSeq, toSeq), hi = Math.max(fromSeq, toSeq);
  const sorted = [...bars].sort((a, b) => a.open_time - b.open_time);
  const hits: number[] = [];
  sorted.forEach((bar, index) => { if (bar.closed && bar.seq >= lo && bar.seq <= hi && bar.seq > 0) hits.push(index); });
  if (hits.length === 0) return null;
  const first = hits[0] ?? 0, last = hits[hits.length - 1] ?? first;
  const from = sorted[Math.max(0, first - pad)]?.open_time, to = sorted[Math.min(sorted.length - 1, last + pad)]?.open_time;
  if (from === undefined || to === undefined) return null;
  return { from, to, times: hits.map((i) => sorted[i]?.open_time ?? 0) };
}

/**
 * Focus highlight below the targeted bars: labelled dots on the range ends ("K5" … "K1"), quiet dots in between
 * (ends only for ranges over 24 bars). Emphasis `focus` draws them larger than any other marker.
 */
export function focusMarkers(bars: readonly SequencedBar[], fromSeq: number, toSeq: number): ReplayMarker[] {
  const lo = Math.min(fromSeq, toSeq), hi = Math.max(fromSeq, toSeq);
  const hits = bars.filter((bar) => bar.closed && bar.seq > 0 && bar.seq >= lo && bar.seq <= hi);
  const ends = new Set([lo, hi]);
  return hits
    .filter((bar) => hits.length <= 24 || ends.has(bar.seq))
    .map((bar): ReplayMarker => ({
      id: `focus:${bar.seq}`, tradeId: '', time: bar.open_time, side: 'buy', position: 'belowBar', shape: 'circle',
      text: ends.has(bar.seq) ? `K${bar.seq}` : '', emphasis: 'focus',
    }))
    .sort((a, b) => a.time - b.time);
}
