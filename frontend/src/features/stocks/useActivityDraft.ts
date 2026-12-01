import { useCallback, useMemo, useState } from 'react';
import type { StockActivity, StockActivityInput, StockActivityType } from '../../contracts/types';
import { abs, add, compare, mul, neg, normalizeDecimal, sign, sub } from './lib/decimal';
import { etLocalToUTC, utcToETLocal } from './lib/format';

// The one activity draft model (R2-P1). The inline entry bar, the inline row editor and the
// dossier quick actions all build their request through this hook, so there is exactly one
// `build()`: an untouched timestamp is submitted verbatim (nanoseconds, DST fold included).

export const activityLabels: Record<StockActivityType, string> = {
  BUY: '买入', SELL: '卖出', DIVIDEND: '现金分红', DRIP: '红利再投', SPLIT: '拆股/合股',
  DEPOSIT: '入金', WITHDRAWAL: '出金', FEE: '费用', TAX: '税', INTEREST: '利息',
};
export const activityShort: Record<StockActivityType, string> = {
  BUY: '买', SELL: '卖', DIVIDEND: '股息', DRIP: 'DRIP', SPLIT: '拆股',
  DEPOSIT: '入金', WITHDRAWAL: '出金', FEE: '费用', TAX: '税', INTEREST: '利息',
};
export const activityTypes: StockActivityType[] = ['BUY', 'SELL', 'DIVIDEND', 'DRIP', 'DEPOSIT', 'WITHDRAWAL', 'INTEREST', 'FEE', 'TAX', 'SPLIT'];

export const tradeTypes: StockActivityType[] = ['BUY', 'SELL', 'DRIP'];
export const symbolRequired: StockActivityType[] = ['BUY', 'SELL', 'DRIP', 'SPLIT', 'DIVIDEND'];
export const symbolOptional: StockActivityType[] = ['FEE', 'TAX'];
/** Cash types whose stored net_amount is negative; the form asks for a positive magnitude. */
export const outflowTypes: StockActivityType[] = ['WITHDRAWAL', 'FEE', 'TAX'];

/** D4: dividends are booked gross, withholding goes to a separate TAX row; commissions sit inside trade cost (D5). */
export const typeHints: Record<StockActivityType, string> = {
  BUY: '净额 = −(股数 × 成交价 + 手续费)，可按券商对账单实付金额微调；佣金计入持仓成本。',
  SELL: '净额 = 股数 × 成交价 − 手续费，按 FIFO 先进先出扣减批次。',
  DRIP: '红利再投：先记一笔「现金分红」（毛额），再记本笔；净额 = −(股数 × 价格 + 费用)。',
  SPLIT: '比例 = 新股数 ÷ 旧股数：10 代表 1 拆 10，0.5 代表 2 合 1；不产生现金变化，批次成本不变。',
  DIVIDEND: '记分红毛额（与券商对账单一致）；预扣税另记一笔「税」。',
  DEPOSIT: '转入账户的现金金额。', WITHDRAWAL: '转出账户的现金金额（填正数，系统按流出记账）。',
  FEE: '平台费、数据费等（填正数，按流出记账）；交易佣金请填在买卖流水的手续费里。', TAX: '股息预扣税等（填正数，按流出记账）。', INTEREST: '现金余额利息收入。',
};

export interface Draft {
  account_id: string; type: StockActivityType; when: string; whenEdited: boolean; symbol: string;
  qty: string; price: string; fee: string; ratio: string; amount: string; net: string; netManual: boolean; notes: string;
}

/** Pre-filled values for a new activity (quick actions, "复制为新"). */
export type DraftPreset = Partial<Omit<Draft, 'whenEdited' | 'netManual' | 'net'>>;

export function nowETLocal() {
  return utcToETLocal(new Date().toISOString()).slice(0, 16);
}

function draftFrom(activity: StockActivity | null, accountId: string, preset?: DraftPreset): Draft {
  if (!activity) {
    return {
      account_id: accountId, type: 'BUY', when: nowETLocal(), symbol: '', qty: '', price: '', fee: '0', ratio: '', amount: '', notes: '',
      ...preset, whenEdited: false, net: '', netManual: false,
    };
  }
  const isTrade = tradeTypes.includes(activity.activity_type);
  return {
    account_id: activity.account_id, type: activity.activity_type, when: utcToETLocal(activity.occurred_at), whenEdited: false, symbol: activity.symbol ?? '',
    qty: activity.qty ?? '', price: activity.price ?? '', fee: activity.fee, ratio: activity.split_ratio ?? '',
    amount: isTrade ? '' : abs(activity.net_amount), net: activity.net_amount, netManual: isTrade, notes: activity.notes_md,
  };
}

/** The fields of an existing activity as a preset for "复制为新" (time resets to now). */
export function presetFromActivity(activity: StockActivity): DraftPreset {
  const isTrade = tradeTypes.includes(activity.activity_type);
  return {
    account_id: activity.account_id, type: activity.activity_type, symbol: activity.symbol ?? '', qty: activity.qty ?? '', price: activity.price ?? '',
    fee: activity.fee, ratio: activity.split_ratio ?? '', amount: isTrade ? '' : abs(activity.net_amount), notes: activity.notes_md,
  };
}

/** Auto net cash delta for trade types; null while inputs are incomplete. */
export function autoNet(d: Pick<Draft, 'type' | 'qty' | 'price' | 'fee'>): string | null {
  const qty = normalizeDecimal(d.qty), price = normalizeDecimal(d.price), fee = normalizeDecimal(d.fee || '0');
  if (!qty || !price || !fee) return null;
  const gross = mul(qty, price);
  if (d.type === 'SELL') return sub(gross, fee);
  return neg(add(gross, fee));
}

export function useActivityDraft(activity: StockActivity | null, accountId: string, preset?: DraftPreset) {
  const [d, setD] = useState<Draft>(() => draftFrom(activity, accountId, preset));
  const set = useCallback((patch: Partial<Draft>) => setD((prev) => ({ ...prev, ...patch })), []);
  const isTrade = tradeTypes.includes(d.type);
  const auto = isTrade ? autoNet(d) : null;
  const effectiveNet = isTrade ? (d.netManual ? normalizeDecimal(d.net) : auto) : null;
  const drift = isTrade && d.netManual && auto && effectiveNet ? sub(effectiveNet, auto) : null;

  const build = useCallback((): StockActivityInput => {
    const occurred = !d.whenEdited && activity ? activity.occurred_at : etLocalToUTC(d.when);
    if (!occurred) throw new Error('请选择发生时间');
    const symbol = d.symbol.trim().toUpperCase();
    const base: StockActivityInput = {
      account_id: d.account_id, activity_type: d.type, occurred_at: occurred, notes_md: d.notes,
      symbol: null, qty: null, price: null, fee: '0', net_amount: '0', split_ratio: null,
    };
    if (!d.account_id) throw new Error('请选择账户');
    if (symbolRequired.includes(d.type) && !symbol) throw new Error('请填写股票代码');
    if (symbolRequired.includes(d.type) || (symbolOptional.includes(d.type) && symbol)) base.symbol = symbol;
    if (isTrade) {
      const qty = normalizeDecimal(d.qty), price = normalizeDecimal(d.price), fee = normalizeDecimal(d.fee || '0');
      if (!qty || sign(qty) <= 0) throw new Error('股数必须是正数');
      if (!price || sign(price) <= 0) throw new Error('成交价必须是正数');
      if (!fee || sign(fee) < 0) throw new Error('手续费不能为负');
      if (!effectiveNet) throw new Error('现金净额格式不正确');
      if (d.type === 'BUY' && sign(effectiveNet) >= 0) throw new Error('买入的现金净额必须为负（付款）');
      if (d.type === 'SELL' && sign(effectiveNet) < 0) throw new Error('卖出的现金净额不能为负');
      if (d.type === 'DRIP' && sign(effectiveNet) > 0) throw new Error('红利再投的现金净额不能为正');
      return { ...base, qty, price, fee, net_amount: effectiveNet };
    }
    if (d.type === 'SPLIT') {
      const ratio = normalizeDecimal(d.ratio);
      if (!ratio || sign(ratio) <= 0) throw new Error('拆股比例必须是正数');
      if (compare(ratio, '1') === 0) throw new Error('比例为 1 不会改变持仓');
      return { ...base, split_ratio: ratio };
    }
    const amount = normalizeDecimal(d.amount);
    if (!amount || sign(amount) < 0 || (d.type !== 'DIVIDEND' && sign(amount) === 0)) throw new Error('金额请填写正数');
    return { ...base, net_amount: outflowTypes.includes(d.type) ? neg(amount) : amount };
  }, [d, activity, isTrade, effectiveNet]);

  /** The request the draft would send right now, or null while it is incomplete (drives dry-run). */
  const candidate = useMemo(() => {
    try { return build(); } catch { return null; }
  }, [build]);

  return { d, set, isTrade, auto, effectiveNet, drift, build, candidate, original: activity?.occurred_at ?? null };
}
