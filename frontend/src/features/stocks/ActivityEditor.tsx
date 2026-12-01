import { useEffect, useId, useMemo, useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { ArrowRight, Calculator, CornerDownLeft, FlaskConical, RotateCcw } from 'lucide-react';
import { api } from '../../contracts/api';
import type { StockAccount, StockActivity, StockActivityImpact, StockActivityInput, StockActivityType } from '../../contracts/types';
import { PrivacyEditNotice } from '../statistics/shared/PrivacyEditNotice';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import { neg, normalizeDecimal, sign, sub } from './lib/decimal';
import { dayET, errorText, isAbort, money, price, quantity, signedMoney, tone } from './lib/format';
import { bumpStockRevision } from './lib/hooks';
import { Notice } from './ui';
import {
  activityShort, activityTypes, outflowTypes, symbolOptional, symbolRequired, typeHints, useActivityDraft,
} from './useActivityDraft';
import type { DraftPreset } from './useActivityDraft';

// Inline activity editor (no dialogs): the entry bar, the row editor, "复制为新" and the dossier
// quick actions. Every variant previews its ledger impact through POST /activities/dry-run first.

export function ActivityEditor({
  activity, preset, accounts, defaultAccount, zen, variant, regionLabel, types = activityTypes,
  lockAccount = false, lockSymbol = false, submitLabel, onSaved, onCancel, extra,
}: {
  activity: StockActivity | null;
  preset?: DraftPreset;
  accounts: StockAccount[];
  defaultAccount: string;
  zen: boolean;
  variant: 'bar' | 'row' | 'quick';
  regionLabel: string;
  types?: StockActivityType[];
  lockAccount?: boolean;
  lockSymbol?: boolean;
  submitLabel?: string;
  onSaved: (saved: StockActivity) => void;
  onCancel: () => void;
  extra?: ReactNode;
}) {
  const draft = useActivityDraft(activity, defaultAccount, preset);
  const { d, set, isTrade, auto, drift, build, candidate } = draft;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lifetime = useEditorLifetime();
  const formId = useId();
  const writable = useMemo(() => accounts.filter((a) => !a.is_archived || a.id === activity?.account_id), [accounts, activity]);
  const showSymbol = symbolRequired.includes(d.type) || symbolOptional.includes(d.type);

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
      if (signal.aborted) return;
      bumpStockRevision();
      onSaved(saved);
    } catch (e) {
      if (!signal.aborted) setError(errorText(e));
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onCancel();
    }
  }

  if (zen) return <section className={`pf-editor pf-editor--${variant}`} aria-label={regionLabel}><PrivacyEditNotice className="pf-muted" /></section>;

  return (
    <section className={`pf-editor pf-editor--${variant}`} aria-label={regionLabel} onKeyDown={onKey}>
      <form className="pf-editor-form" onSubmit={submit} id={formId}>
        {types.length > 1 && <div className="pf-typechips" role="group" aria-label="活动类型">
          {types.map((t) => <button key={t} type="button" aria-pressed={d.type === t} data-kind={t}
            onClick={() => set({ type: t, netManual: false, net: '' })}><i aria-hidden="true" />{activityShort[t]}</button>)}
        </div>}
        <div className="pf-editor-grid">
          {!lockAccount && <label className="pf-field">账户
            <select required value={d.account_id} onChange={(e) => set({ account_id: e.target.value })}>
              {writable.length === 0 && <option value="">请先新建股票账户</option>}
              {writable.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>}
          {showSymbol && !lockSymbol && <label className="pf-field pf-field--sym">股票代码{symbolOptional.includes(d.type) ? '（可选）' : ''}
            <input required={symbolRequired.includes(d.type)} value={d.symbol} autoCapitalize="characters" spellCheck={false} placeholder="NVDA"
              pattern="[A-Za-z][A-Za-z0-9]{0,11}([.\-][A-Za-z0-9]{1,5})?" onChange={(e) => set({ symbol: e.target.value.toUpperCase() })} />
          </label>}
          <label className="pf-field pf-field--when">发生时间（美东）
            <input type="datetime-local" step="1" required value={d.when} onChange={(e) => set({ when: e.target.value, whenEdited: true })} />
            {draft.original && <small className={d.whenEdited ? 'is-warn' : ''}>
              {d.whenEdited ? '已修改时间，将按新时间重排 FIFO' : <>原始 <code>{draft.original}</code>，未改动将精确保留</>}
            </small>}
          </label>
          {isTrade && <>
            <label className="pf-field pf-field--num">股数
              <input required inputMode="decimal" value={d.qty} onChange={(e) => set({ qty: e.target.value })} placeholder="10" />
            </label>
            <label className="pf-field pf-field--num">成交价（USD）
              <input required inputMode="decimal" value={d.price} onChange={(e) => set({ price: e.target.value })} placeholder="200.00" />
            </label>
            <label className="pf-field pf-field--num">手续费（USD）
              <input inputMode="decimal" value={d.fee} onChange={(e) => set({ fee: e.target.value })} placeholder="0" />
            </label>
          </>}
          {d.type === 'SPLIT' && <label className="pf-field pf-field--num">拆股比例（新 ÷ 旧）
            <input required inputMode="decimal" value={d.ratio} onChange={(e) => set({ ratio: e.target.value })} placeholder="10" />
          </label>}
          {!isTrade && d.type !== 'SPLIT' && <label className="pf-field pf-field--num">{d.type === 'DIVIDEND' ? '分红毛额' : '金额'}（USD）
            <input required inputMode="decimal" value={d.amount} onChange={(e) => set({ amount: e.target.value })} placeholder="0.00" />
          </label>}
        </div>
        {isTrade && <div className="pf-netline">
          <span className="pf-netline-label"><Calculator size={13} aria-hidden="true" />现金净额</span>
          <input className="pf-input" inputMode="decimal" aria-label="现金净额（可按对账单微调）" value={d.netManual ? d.net : (auto ?? '')}
            placeholder="填写股数与价格后自动计算" onChange={(e) => set({ net: e.target.value, netManual: true })} />
          <span className="pf-muted">{d.netManual ? '按对账单改' : `自动 ${auto ? signedMoney(auto, zen) : '—'}`}
            {drift && sign(drift) !== 0 && <> · 相差 <b className="is-warn">{signedMoney(drift, zen)}</b></>}</span>
          {d.netManual && <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => set({ netManual: false, net: '' })}>
            <RotateCcw size={13} aria-hidden="true" />恢复自动
          </button>}
        </div>}
        {!isTrade && d.type !== 'SPLIT' && d.amount && normalizeDecimal(d.amount) && <p className="pf-muted">记账现金变化
          {' '}{signedMoney(outflowTypes.includes(d.type) ? neg(normalizeDecimal(d.amount) ?? '0') : normalizeDecimal(d.amount), zen)}</p>}
        <label className="pf-field pf-field--wide">备注（Markdown，可选）
          <textarea value={d.notes} onChange={(e) => set({ notes: e.target.value })} rows={variant === 'quick' ? 1 : 2} placeholder="例如：财报后加仓 / 券商流水号" />
        </label>
        <DryRunImpact input={candidate} activityId={activity?.id ?? null} zen={zen} hint={typeHints[d.type]} />
        {extra}
        {error && <Notice tone="error" title="无法保存">{error}</Notice>}
        <div className="pf-editor-foot">
          <span className="pf-muted pf-kbd-hint">Esc 收起 · Enter 提交</span>
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" onClick={onCancel}>取消</button>
          <button type="submit" className="pf-btn pf-btn--primary pf-btn--sm" disabled={saving || !d.account_id}>
            <CornerDownLeft size={13} aria-hidden="true" />{saving ? '保存中…' : submitLabel ?? (activity ? '保存修改' : '记入账本')}
          </button>
        </div>
      </form>
    </section>
  );
}

/** Live ledger impact of a candidate activity (read-only replay on the server; nothing is written). */
export function DryRunImpact({ input, activityId, zen, hint, compact = false }: {
  input: StockActivityInput | null; activityId: string | null; zen: boolean; hint?: string; compact?: boolean;
}) {
  const key = input ? JSON.stringify({ activityId, input }) : '';
  // A response only ever describes the exact input it was requested for (`resolved.key`). While the
  // current input has no response yet, nothing from an older input is shown.
  const [resolved, setResolved] = useState<{ key: string; impact: StockActivityImpact | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!key || !input || zen) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api.dryRunStockActivity({ activity_id: activityId, input }, controller.signal).then((impact) => {
        if (!controller.signal.aborted) setResolved({ key, impact, error: null });
      }, (error: unknown) => {
        if (!controller.signal.aborted && !isAbort(error)) setResolved({ key, impact: null, error: errorText(error) });
      });
    }, 280);
    return () => { controller.abort(); window.clearTimeout(timer); };
    // key captures input and activityId.
  }, [key, zen]);

  if (zen) return null;
  const current = resolved?.key === key ? resolved : null;
  const impact = current?.impact ?? null;
  const pending = input !== null && current === null;
  return (
    <div className={`pf-impact${compact ? ' pf-impact--compact' : ''}`} aria-live="polite" aria-busy={pending}>
      <span className="pf-impact-tag"><FlaskConical size={12} aria-hidden="true" />影响预演</span>
      {!input && <span className="pf-muted">{hint ?? '填写完整后自动预演记账影响'}</span>}
      {pending && <span className="pf-muted">{resolved ? '正在重算 FIFO 影响…' : '正在按账本重放预演…'}</span>}
      {input && current?.error && <span className="is-neg" role="alert">{current.error}</span>}
      {input && impact?.error && <span className="is-neg" role="alert">{impact.error.message}</span>}
      {input && impact && !impact.error && <ImpactFacts impact={impact} input={input} zen={zen} />}
    </div>
  );
}

function Delta({ label, before, after, render }: { label: string; before: string | null; after: string | null; render: (v: string | null) => string }) {
  if (before === after) return <span className="pf-impact-fact"><em>{label}</em>{render(after)}</span>;
  return <span className="pf-impact-fact"><em>{label}</em>{render(before)}<ArrowRight size={11} aria-hidden="true" /><b>{render(after)}</b></span>;
}

function ImpactFacts({ impact, input, zen }: { impact: StockActivityImpact; input: StockActivityInput; zen: boolean }) {
  const cashDelta = sub(impact.cash_after, impact.cash_before);
  return <>
    <Delta label="现金" before={impact.cash_before} after={impact.cash_after} render={(v) => money(v, zen)} />
    {sign(cashDelta) !== 0 && <span className={`pf-impact-fact ${tone(cashDelta)}`}>{signedMoney(cashDelta, zen)}</span>}
    {input.symbol && <Delta label={`${input.symbol} 股数`} before={impact.qty_before} after={impact.qty_after} render={(v) => quantity(v)} />}
    {input.symbol && (impact.avg_cost_before || impact.avg_cost_after) && <Delta label="均价" before={impact.avg_cost_before} after={impact.avg_cost_after} render={(v) => price(v == null ? null : roundPrice(v), zen)} />}
    {impact.realized_pnl != null && <span className="pf-impact-fact"><em>预估已实现</em><b className={tone(impact.realized_pnl)}>{signedMoney(impact.realized_pnl, zen)}</b></span>}
    {impact.lots_consumed.length > 0 && <span className="pf-impact-lots">
      FIFO 扣减：{impact.lots_consumed.map((lot) => `${dayET(lot.opened_at)} 批 ${quantity(lot.qty)} 股（成本 ${money(lot.cost_basis, zen)}）`).join('；')}
    </span>}
  </>;
}

/** Average costs come back with 24 fraction digits; two are enough on screen. */
function roundPrice(value: string) {
  const [whole = '0', fraction = ''] = value.split('.');
  return fraction ? `${whole}.${fraction.slice(0, 4)}` : whole;
}
