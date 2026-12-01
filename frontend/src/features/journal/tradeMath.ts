import type { Decimal, TradeDetail, TradeInput } from '../../contracts/types';
import { addDecimals, compareDecimals, multiplyDecimals, negateDecimal, subtractDecimals } from './format';

export interface PositionStory {
  firstQty: Decimal | null;
  maxQty: Decimal | null;
  adds: number;
  exits: number;
  /** Gross P&L of the first entry only, at the average exit price. */
  firstLegGross: Decimal | null;
  /** Gross P&L contributed by scale-ins (total gross minus first entry). */
  addsGross: Decimal | null;
}

/** Derives "2 → 8 手" position evolution and splits first entry vs scale-in P&L exactly. */
export function positionStory(trade: TradeDetail): PositionStory {
  const legs = [...trade.executions].sort((a, b) => a.sort_order - b.sort_order || a.executed_at.localeCompare(b.executed_at));
  if (legs.length === 0) {
    return { firstQty: trade.total_qty, maxQty: trade.total_qty, adds: 0, exits: 0, firstLegGross: null, addsGross: null };
  }
  const opening = trade.direction === 'LONG' ? 'BUY' : 'SELL';
  let net = '0';
  let maxQty = '0';
  let adds = -1;
  let exits = 0;
  for (const leg of legs) {
    if (leg.action === opening) { net = addDecimals([net, leg.qty]); adds += 1; } else { net = subtractDecimals(net, leg.qty); exits += 1; }
    const held = net.startsWith('-') ? negateDecimal(net) : net;
    if (compareDecimals(held, maxQty) > 0) maxQty = held;
  }
  const first = legs.find((leg) => leg.action === opening) ?? null;
  let firstLegGross: Decimal | null = null;
  let addsGross: Decimal | null = null;
  if (first && trade.avg_exit_price != null && trade.gross_pnl != null && adds > 0) {
    const move = trade.direction === 'LONG' ? subtractDecimals(trade.avg_exit_price, first.price) : subtractDecimals(first.price, trade.avg_exit_price);
    firstLegGross = multiplyDecimals([move, first.qty, trade.multiplier_snapshot]);
    addsGross = subtractDecimals(trade.gross_pnl, firstLegGross);
  }
  return { firstQty: first?.qty ?? null, maxQty, adds: Math.max(adds, 0), exits, firstLegGross, addsGross };
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Rebuilds a full TradeInput from a stored trade so review edits keep the ledger intact. The v3 review
 * attributes and the optimistic-lock revision are always carried, so a PUT never clears them.
 */
export function tradeToInput(trade: TradeDetail, patch: Partial<TradeInput> = {}): TradeInput {
  const input: Mutable<TradeInput> = {
    expected_revision: trade.revision,
    mode: trade.executions.length > 0 ? 'EXECUTIONS' : 'QUICK',
    workbook_id: trade.workbook_id,
    trading_day: trade.trading_day,
    symbol: trade.symbol,
    raw_symbol: trade.raw_symbol,
    trade_style: trade.trade_style,
    market_cycle: trade.market_cycle,
    always_in: trade.always_in,
    setup_tags: trade.setup_tags,
    mistake_tags: trade.mistake_tags,
    plan_adherence: trade.plan_adherence,
    grade: trade.grade,
    notes_md: trade.notes_md,
    lesson_summary_md: trade.lesson_summary_md,
    signal_bar_quality: trade.signal_bar_quality,
    entry_order_type: trade.entry_order_type,
    open_type: trade.open_type,
    ref_aligned: trade.ref_aligned,
  };
  const optional = <K extends keyof TradeInput>(key: K, value: TradeInput[K] | null) => { if (value != null) input[key] = value; };
  optional('initial_stop_price', trade.initial_stop_price);
  optional('target_price', trade.target_price);
  optional('mae_price', trade.mae_price);
  optional('mfe_price', trade.mfe_price);
  optional('screenshot_attachment_id', trade.screenshot_attachment_id);
  if (Array.isArray(trade.attachments)) {
    input.attachments = trade.attachments.map((att, index) => ({
      attachment_id: att.attachment_id,
      category: att.category,
      caption: att.caption,
      sort_order: index,
    }));
  }
  if (trade.is_manual_r && trade.realized_r != null) { input.is_manual_r = true; input.realized_r = trade.realized_r; }
  if (input.mode === 'EXECUTIONS') {
    input.execution_legs = trade.executions.map((leg) => ({
      executed_at: leg.executed_at, action: leg.action, qty: leg.qty, price: leg.price, fee: leg.fee,
      ...(leg.leg_note ? { leg_note: leg.leg_note } : {}),
    }));
  } else {
    input.opened_at = trade.opened_at;
    input.direction = trade.direction;
    input.net_pnl = trade.net_pnl;
    input.total_fees = trade.total_fees;
    optional('closed_at', trade.closed_at);
    optional('total_qty', trade.total_qty);
    optional('avg_entry_price', trade.avg_entry_price);
    optional('avg_exit_price', trade.avg_exit_price);
  }
  return { ...input, ...patch };
}
