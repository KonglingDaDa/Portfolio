import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Calculator, RotateCcw } from 'lucide-react';
import { api } from '../../contracts/api';
import type { StockAccount, StockActivity, StockActivityInput, StockActivityType } from '../../contracts/types';
import { abs, add, compare, mul, neg, normalizeDecimal, sign, sub } from './lib/decimal';
import { errorText, etLocalToUTC, signedMoney, utcToETLocal } from './lib/format';
import { Notice } from './ui';
import { PrivacyEditNotice } from '../statistics/shared/PrivacyEditNotice';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';

export const activityLabels: Record<StockActivityType, string> = {
  BUY: '买入', SELL: '卖出', DIVIDEND: '现金分红', DRIP: '红利再投', SPLIT: '拆股/合股',
  DEPOSIT: '入金', WITHDRAWAL: '出金', FEE: '费用', TAX: '税', INTEREST: '利息',
};
export const activityTypes = Object.keys(activityLabels) as StockActivityType[];

const tradeTypes: StockActivityType[] = ['BUY', 'SELL', 'DRIP'];
const symbolRequired: StockActivityType[] = ['BUY', 'SELL', 'DRIP', 'SPLIT', 'DIVIDEND'];
const symbolOptional: StockActivityType[] = ['FEE', 'TAX'];
/** Cash types whose stored net_amount is negative; the form asks for a positive magnitude. */
const outflowTypes: StockActivityType[] = ['WITHDRAWAL', 'FEE', 'TAX'];

const typeHints: Record<StockActivityType, string> = {
  BUY: '净额 = −(股数 × 成交价 + 手续费)，可按券商对账单实付金额微调。',
  SELL: '净额 = 股数 × 成交价 − 手续费，按 FIFO 先进先出扣减批次。',
  DRIP: '红利再投：先记一笔「现金分红」，再记本笔；净额 = −(股数 × 价格 + 费用)。',
  SPLIT: '比例 = 新股数 ÷ 旧股数：2 代表 1 拆 2，0.5 代表 2 合 1；不产生现金变化，批次成本不变。',
  DIVIDEND: '填写实际到账的税后现金金额。',
  DEPOSIT: '转入账户的现金金额。', WITHDRAWAL: '转出账户的现金金额（填正数，系统按流出记账）。',
  FEE: '平台费、数据费等（填正数，按流出记账）。', TAX: '预扣税等（填正数，按流出记账）。', INTEREST: '现金余额利息收入。',
};

function nowETLocal() {
  return utcToETLocal(new Date().toISOString());
}

interface Draft {
  account_id: string; type: StockActivityType; when: string; whenEdited: boolean; symbol: string;
  qty: string; price: string; fee: string; ratio: string; amount: string; net: string; netManual: boolean; notes: string;
}

function draftFrom(activity: StockActivity | null, accountId: string): Draft {
  if (!activity) {
    return { account_id: accountId, type: 'BUY', when: nowETLocal(), whenEdited: false, symbol: '', qty: '', price: '', fee: '0', ratio: '', amount: '', net: '', netManual: false, notes: '' };
  }
  const isTrade = tradeTypes.includes(activity.activity_type);
  return {
    account_id: activity.account_id, type: activity.activity_type, when: utcToETLocal(activity.occurred_at), whenEdited: false, symbol: activity.symbol ?? '',
    qty: activity.qty ?? '', price: activity.price ?? '', fee: activity.fee, ratio: activity.split_ratio ?? '',
    amount: isTrade ? '' : abs(activity.net_amount), net: activity.net_amount, netManual: isTrade, notes: activity.notes_md,
  };
}

/** Auto net cash delta for trade types; null while inputs are incomplete. */
function autoNet(d: Draft): string | null {
  const qty = normalizeDecimal(d.qty), price = normalizeDecimal(d.price), fee = normalizeDecimal(d.fee || '0');
  if (!qty || !price || !fee) return null;
  const gross = mul(qty, price);
  if (d.type === 'SELL') return sub(gross, fee);
  return neg(add(gross, fee));
}

export function ActivityForm({ activity, accounts, defaultAccount, zen, onSaved, onCancel }: {
  activity: StockActivity | null; accounts: StockAccount[]; defaultAccount: string; zen: boolean; onSaved: (saved: StockActivity) => void; onCancel: () => void;
}) {
  const [d, setD] = useState<Draft>(() => draftFrom(activity, defaultAccount));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lifetime = useEditorLifetime();
  const set = (patch: Partial<Draft>) => setD((prev) => ({ ...prev, ...patch }));
  const isTrade = tradeTypes.includes(d.type);
  const auto = isTrade ? autoNet(d) : null;
  const effectiveNet = isTrade ? (d.netManual ? normalizeDecimal(d.net) : auto) : null;
  const drift = isTrade && d.netManual && auto && effectiveNet ? sub(effectiveNet, auto) : null;
  const writable = useMemo(() => accounts.filter((a) => !a.is_archived || a.id === activity?.account_id), [accounts, activity]);

  function build(): StockActivityInput {
    const occurred = !d.whenEdited && activity ? activity.occurred_at : etLocalToUTC(d.when);
    if (!occurred) throw new Error('请选择发生时间');
    const symbol = d.symbol.trim().toUpperCase();
    const base: StockActivityInput = {
      account_id: d.account_id, activity_type: d.type, occurred_at: occurred, notes_md: d.notes,
      symbol: null, qty: null, price: null, fee: '0', net_amount: '0', split_ratio: null,
    };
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
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const signal = lifetime.current;
    if (zen || saving || !signal || signal.aborted) return;
    setError(null);
    let input: StockActivityInput;
    try { input = build(); } catch (e) { setError(errorText(e)); return; }
    setSaving(true);
    try {
      const saved = activity ? await api.updateStockActivity(activity.id, input) : await api.createStockActivity(input);
      if (!signal.aborted) onSaved(saved);
    } catch (e) {
      if (!signal.aborted) setError(errorText(e));
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  if (zen) return <PrivacyEditNotice className="pf-muted" />;

  return (
    <form className="pf-form" onSubmit={submit}>
      <div className="pf-form-grid">
        <label className="pf-field">账户
          <select required value={d.account_id} onChange={(e) => set({ account_id: e.target.value })}>
            {writable.length === 0 && <option value="">请先新建股票账户</option>}
            {writable.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label className="pf-field">活动类型
          <select value={d.type} onChange={(e) => set({ type: e.target.value as StockActivityType, netManual: false, net: '' })}>
            {activityTypes.map((t) => <option key={t} value={t}>{activityLabels[t]}（{t}）</option>)}
          </select>
        </label>
        <label className="pf-field">发生时间（美东）
          <input type="datetime-local" step="1" required value={d.when} onChange={(e) => set({ when: e.target.value, whenEdited: true })} />
        </label>
        {(symbolRequired.includes(d.type) || symbolOptional.includes(d.type)) && <label className="pf-field">股票代码{symbolOptional.includes(d.type) ? '（可选）' : ''}
          <input required={symbolRequired.includes(d.type)} value={d.symbol} autoCapitalize="characters" spellCheck={false} placeholder="AAPL"
            pattern="[A-Za-z][A-Za-z0-9]{0,11}([.\-][A-Za-z0-9]{1,5})?" onChange={(e) => set({ symbol: e.target.value.toUpperCase() })} />
          <small>新代码会自动登记为美股品种</small>
        </label>}
        {isTrade && <>
          <label className="pf-field">股数
            <input required inputMode="decimal" value={d.qty} onChange={(e) => set({ qty: e.target.value })} placeholder="10" />
          </label>
          <label className="pf-field">成交价（USD）
            <input required inputMode="decimal" value={d.price} onChange={(e) => set({ price: e.target.value })} placeholder="200.00" />
          </label>
          <label className="pf-field">手续费（USD）
            <input inputMode="decimal" value={d.fee} onChange={(e) => set({ fee: e.target.value })} placeholder="0" />
          </label>
        </>}
        {d.type === 'SPLIT' && <label className="pf-field">拆股比例（新 ÷ 旧）
          <input required inputMode="decimal" value={d.ratio} onChange={(e) => set({ ratio: e.target.value })} placeholder="2" />
          <small>2 代表 1 拆 2；0.5 代表 2 合 1</small>
        </label>}
        {!isTrade && d.type !== 'SPLIT' && <label className="pf-field">{d.type === 'DIVIDEND' ? '税后到账金额' : '金额'}（USD）
          <input required inputMode="decimal" value={d.amount} onChange={(e) => set({ amount: e.target.value })} placeholder="0.00" />
          <small>{outflowTypes.includes(d.type) ? '填正数，按现金流出记账' : '现金流入'}</small>
        </label>}
      </div>
      {isTrade && <div className="pf-card" style={{ padding: '.75rem .85rem', display: 'grid', gap: '.55rem' }}>
        <div className="pf-inline">
          <span className="pf-section-title"><Calculator size={14} aria-hidden="true" />现金净额（net_amount）</span>
          <span className="pf-muted">自动计算 {auto ? signedMoney(auto, zen) : '—'}</span>
        </div>
        <div className="pf-inline">
          <input className="pf-input" inputMode="decimal" aria-label="现金净额（可按对账单微调）" value={d.netManual ? d.net : (auto ?? '')}
            placeholder="填写股数与价格后自动计算" onChange={(e) => set({ net: e.target.value, netManual: true })} />
          {d.netManual && <button type="button" className="pf-btn pf-btn--sm" onClick={() => set({ netManual: false, net: '' })}>
            <RotateCcw size={13} aria-hidden="true" />恢复自动
          </button>}
        </div>
        <small className="pf-muted">{d.netManual ? '已按券商对账单手动调整（用于消除四舍五入尾差）' : '按需直接修改为对账单实收实付金额'}
          {drift && sign(drift) !== 0 && <> · 与自动计算相差 <b className="is-warn">{signedMoney(drift, zen)}</b></>}</small>
      </div>}
      <label className="pf-field">备注（Markdown，可选）
        <textarea value={d.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} placeholder="例如：财报后加仓 / 券商流水号" />
      </label>
      <Notice tone="info">{typeHints[d.type]}</Notice>
      {d.type !== 'SPLIT' && !isTrade && d.amount && normalizeDecimal(d.amount) && <p className="pf-muted">记账现金变化：
        {signedMoney(outflowTypes.includes(d.type) ? neg(normalizeDecimal(d.amount) ?? '0') : normalizeDecimal(d.amount), zen)}</p>}
      {error && <Notice tone="error" title="无法保存">{error}</Notice>}
      <div className="pf-dialog-foot">
        <button type="button" className="pf-btn pf-btn--ghost" onClick={onCancel}>取消</button>
        <button type="submit" className="pf-btn pf-btn--primary" disabled={saving || !d.account_id}>{saving ? '保存中…' : activity ? '保存修改' : '记入账本'}</button>
      </div>
    </form>
  );
}
