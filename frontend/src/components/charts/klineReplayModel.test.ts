import { describe, expect, it } from 'vitest';
import type { KlineBar, TradeDetail, TradeExecution } from '../../contracts/types';
import {
  alignToBucket, backfillSummary, buildMarkers, buildPriceLines, candleData, changePct, chartPriceFormatter, createReadGuard, csvProblem,
  defaultInterval, emaData, focusRange, legendFor, MASK, priceText, replayQuery, rLabel, snapToBar, tradeSymbols, tradesForSymbol,
  volumeData,
} from './klineReplayModel';

const trade = (id: string, patch: Partial<TradeDetail> = {}): TradeDetail => ({
  revision: 1, lesson_summary_md: '', signal_bar_quality: '', entry_order_type: '', open_type: '', ref_aligned: 0,
  is_key_trade: false, key_trade_reasons: [], id, workbook_id: 'wb', symbol: 'MES', raw_symbol: 'MESZ6', trading_day: '2026-12-03',
  opened_at: '2026-12-03T14:37:12Z', closed_at: '2026-12-03T15:02:40Z', weekday: 4, direction: 'LONG', trade_style: 'SCALP',
  total_qty: '2', avg_entry_price: '6012.25', avg_exit_price: '6020.5', initial_stop_price: '6008.25', target_price: '6020.25',
  multiplier_snapshot: '5', gross_pnl: '82.5', total_fees: '2.48', net_pnl: '80.02', initial_risk_1r: '40', planned_r: '2',
  realized_r: '2.0625', is_manual_r: false, mae_price: null, mfe_price: null, mae_r: null, mfe_r: null, market_cycle: '', always_in: '',
  setup_tags: [], mistake_tags: [], plan_adherence: 'ON_PLAN', grade: 'NONE', close_outcome: '', notes_md: '', screenshot_attachment_id: null,
  attachment_count: 0, import_batch_id: null, executions: [], attachments: [], ...patch,
});

const leg = (id: string, at: string, action: 'BUY' | 'SELL', qty: string, price: string, order: number): TradeExecution => ({
  id, trade_id: 't', executed_at: at, action, qty, price, fee: '0', leg_note: '', sort_order: order,
});

const bar = (open_time: number, o: string, h: string, l: string, c: string, volume?: string): KlineBar => ({
  open_time, open: o, high: h, low: l, close: c, source: 'PUBLIC', ...(volume === undefined ? {} : { volume }),
});

const unix = (iso: string) => Date.parse(iso) / 1000;
const fiveMinuteBars = (fromIso: string, count: number) => Array.from({ length: count }, (_, i) => unix(fromIso) + i * 300);

describe('symbols and default interval', () => {
  it('lists distinct symbols in first-traded order and filters per symbol', () => {
    const trades = [trade('b', { symbol: 'NQ', opened_at: '2026-12-03T15:00:00Z' }), trade('a'), trade('c', { opened_at: '2026-12-03T16:00:00Z' })];
    expect(tradeSymbols(trades)).toEqual(['MES', 'NQ']);
    expect(tradesForSymbol(trades, 'MES').map((t) => t.id)).toEqual(['a', 'c']);
  });

  it('opens intraday trades on 5m and overnight positions on 1h', () => {
    expect(defaultInterval([trade('a')])).toBe('5m');
    expect(defaultInterval([trade('a', { opened_at: '2026-12-03T20:00:00Z', closed_at: '2026-12-04T15:00:00Z' })])).toBe('1h');
  });
});

describe('execution markers', () => {
  const bars = fiveMinuteBars('2026-12-03T14:00:00Z', 24);

  it('aligns timestamps to the containing bar bucket', () => {
    expect(alignToBucket(unix('2026-12-03T14:37:12Z'), '5m')).toBe(unix('2026-12-03T14:35:00Z'));
    expect(alignToBucket(unix('2026-12-03T14:37:12Z'), '1h')).toBe(unix('2026-12-03T14:00:00Z'));
    expect(snapToBar(unix('2026-12-03T14:37:12Z'), '5m', bars)).toBe(unix('2026-12-03T14:35:00Z'));
    expect(snapToBar(unix('2026-12-03T13:59:59Z'), '5m', bars)).toBeNull();
    expect(snapToBar(unix('2026-12-03T16:05:00Z'), '5m', bars)).toBeNull();
  });

  it('marks each leg: BUY below with an up arrow, SELL above with a down arrow, labelled with the quantity', () => {
    const t = trade('t', { executions: [
      leg('l2', '2026-12-03T14:41:00Z', 'BUY', '1', '6014', 1),
      leg('l1', '2026-12-03T14:37:12Z', 'BUY', '2', '6012', 0),
      leg('l3', '2026-12-03T15:02:40Z', 'SELL', '3', '6020.5', 2),
    ] });
    const markers = buildMarkers([t], '5m', bars);
    expect(markers.map((m) => [m.text, m.position, m.shape, m.time])).toEqual([
      ['B 2', 'belowBar', 'arrowUp', unix('2026-12-03T14:35:00Z')],
      ['B 1', 'belowBar', 'arrowUp', unix('2026-12-03T14:40:00Z')],
      ['S 3', 'aboveBar', 'arrowDown', unix('2026-12-03T15:00:00Z')],
    ]);
  });

  it('falls back to open/close markers for QUICK trades and mirrors them for shorts', () => {
    const long = buildMarkers([trade('q')], '5m', bars);
    expect(long.map((m) => [m.id, m.text, m.side])).toEqual([['q:open', 'B 2', 'buy'], ['q:close', 'S 2', 'sell']]);
    const short = buildMarkers([trade('s', { direction: 'SHORT', closed_at: null })], '5m', bars);
    expect(short.map((m) => [m.text, m.position])).toEqual([['S 2', 'aboveBar']]);
  });

  it('dims the other trades when one trade is focused', () => {
    const markers = buildMarkers([trade('a'), trade('b', { opened_at: '2026-12-03T15:10:00Z', closed_at: '2026-12-03T15:20:00Z' })], '5m', bars, 'b');
    expect(new Set(markers.filter((m) => m.tradeId === 'a').map((m) => m.emphasis))).toEqual(new Set(['dim']));
    expect(new Set(markers.filter((m) => m.tradeId === 'b').map((m) => m.emphasis))).toEqual(new Set(['focus']));
  });
});

describe('privacy redaction', () => {
  it('masks every price in zen mode but keeps percentages, R multiples and volume', () => {
    expect(priceText('6012.25', true)).toBe(MASK);
    expect(priceText('6012.25', false)).toBe('6012.25');
    expect(chartPriceFormatter(true, 2)(6012.25)).toBe(MASK);
    expect(chartPriceFormatter(false, 2)(6012.25)).toBe('6012.25');
    expect(changePct('100', '100.42')).toBe('+0.42%');
    expect(changePct('100', '99.5')).toBe('−0.50%');
    expect(rLabel('1.85')).toBe('+1.85R');
    expect(rLabel('0.5', true)).toBe('−0.50R');

    const bars = [bar(1000, '100', '101', '99', '100.5', '1200'), bar(1300, '100.5', '102', '100', '101.75', '25000')];
    const legend = legendFor(bars, [{ open_time: 1300, value: '100.9' }], null, '5m', true, 2);
    expect(legend).not.toBeNull();
    const text = JSON.stringify(legend);
    expect(text).not.toMatch(/100\.5|101\.75|102|100\.9/);
    expect(legend?.change).toBe('+1.24%');
    expect(legend?.volume).toBe('25.0k');
    expect(legendFor(bars, [], 1000, '5m', false, 2)?.close).toBe('100.50');
  });

  it('never puts a price into a price-line title', () => {
    const t = trade('t', { mae_price: '6009', mfe_price: '6022', mae_r: '0.8125', mfe_r: '2.4375' });
    const lines = buildPriceLines(t, [{ price: 6030, label: '挂单', tone: 'neutral', dashed: true }]);
    expect(lines.map((l) => l.title)).toEqual(['入场', '出场 +2.06R', 'SL −1.00R', 'TP +2.00R', 'MAE −0.81R', 'MFE +2.44R', '挂单']);
    for (const line of lines) expect(line.title).not.toMatch(/\d{3,}/);
    expect(lines.find((l) => l.id === 'stop')?.dashed).toBe(true);
    expect(buildPriceLines(null)).toEqual([]);
  });
});

describe('series data and windows', () => {
  it('sorts and de-duplicates bars, volume and EMA', () => {
    const bars = [bar(600, '2', '3', '1', '2.5'), bar(300, '1', '2', '0.5', '1.5', '10'), bar(600, '2', '3', '1', '2.75', '7')];
    expect(candleData(bars).map((c) => [c.time, c.close])).toEqual([[300, 1.5], [600, 2.75]]);
    expect(volumeData(bars).map((v) => [v.time, v.value, v.up])).toEqual([[300, 10, true], [600, 7, true]]);
    expect(emaData([{ open_time: 600, value: '2.1' }, { open_time: 300, value: '1.4' }])).toEqual([{ time: 300, value: 1.4 }, { time: 600, value: 2.1 }]);
  });

  it('reads locally only and chooses the trade, session or padded window', () => {
    const t = trade('t');
    expect(replayQuery({ symbol: 'MES', interval: '5m', tradeId: 't', trades: [t] })).toEqual({ interval: '5m', auto_fetch: false, trade_id: 't' });
    expect(replayQuery({ symbol: 'MES', interval: '5m', tradingDay: '2026-12-03', trades: [t] }))
      .toEqual({ interval: '5m', auto_fetch: false, trading_day: '2026-12-03', symbol: 'MES' });
    const hourly = replayQuery({ symbol: 'MES', interval: '1h', tradingDay: '2026-12-03', trades: [t] });
    expect(hourly.from_time).toBe('2026-12-01T02:00:00Z');
    expect(hourly.to_time).toBe('2026-12-04T22:00:00Z');
  });

  it('focuses the visible range around one trade', () => {
    const range = focusRange(trade('t'), '5m');
    expect(range).toEqual({ from: unix('2026-12-03T14:35:00Z') - 3600, to: unix('2026-12-03T15:00:00Z') + 3600 });
  });
});

describe('backfill and CSV helpers', () => {
  it('summarises a backfill without prices', () => {
    expect(backfillSummary({ evaluated: 3, updated: 2, skipped: 1, items: [] }).text).toBe('已自动精算回填 2 笔交易的 MAE/MFE，跳过 1 笔。');
    expect(backfillSummary({ evaluated: 1, updated: 0, skipped: 1, items: [{ trade_id: 't', symbol: 'MES', updated: false, bar_count: 0, skip_reason: '已有偏离极值记录' }] }).text)
      .toBe('未更新任何交易（共检查 1 笔）：已有偏离极值记录。');
    expect(backfillSummary({ evaluated: 0, updated: 0, skipped: 0, items: [] }).tone).toBe('info');
  });

  it('pre-checks CSV text', () => {
    expect(csvProblem('  ')).toMatch(/请粘贴/);
    expect(csvProblem('time,open,high,low,close')).toMatch(/至少/);
    expect(csvProblem('time,open,high,low,close\n2026-12-03 09:30,1,2,0.5,1.5')).toBeNull();
  });

  it('invalidates in-flight CSV file reads across close/reopen, Zen toggle, or newer picks', async () => {
    const guard = createReadGuard();
    let release!: (v: string) => void;
    const delayed = new Promise<string>((r) => { release = r; });
    const token = guard.next();
    guard.invalidate();
    expect(guard.isCurrent(token)).toBe(false);
    let state = '';
    void delayed.then((text) => { if (guard.isCurrent(token)) state = text; });
    release('OLD_PRIVATE_CSV_5500.25');
    await delayed;
    expect(state).toBe('');

    const freshToken = guard.next();
    expect(guard.isCurrent(freshToken)).toBe(true);
  });
});
