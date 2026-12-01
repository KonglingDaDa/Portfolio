import { useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { Loader2, Plus, Save, X } from 'lucide-react';
import { AttachmentGalleryEditor } from '../../components/attachments/AttachmentGalleryEditor';
import { galleryProblem, useAttachmentGallery } from '../../components/attachments/gallery';
import { PriceRuler } from '../../components/ui/PriceRuler';
import { api } from '../../contracts/api';
import type { Grade, PlanAdherence, TradeDetail, TradeInput } from '../../contracts/types';
import { tradeToInput } from '../journal/tradeMath';
import { parseDec } from '../statistics/shared/decimal';
import { errorText } from '../statistics/shared/hooks';
import { alwaysInOptions, commonMistakes, commonSetups, marketCycles, mistakeHint } from '../statistics/shared/labels';
import { PrivacyEditNotice } from '../statistics/shared/PrivacyEditNotice';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import { ErrorBanner, Segmented } from '../statistics/shared/ui';
import { splitTradeNotes } from './dossier';

interface Form {
  stop: string; target: string; mae: string; mfe: string; grade: Grade; adherence: PlanAdherence;
  cycle: string; alwaysIn: string; setups: string[]; mistakes: string[]; notes: string;
}
type PriceKey = 'stop' | 'target' | 'mae' | 'mfe';
const priceFields: readonly { key: PriceKey; label: string; field: 'initial_stop_price' | 'target_price' | 'mae_price' | 'mfe_price' }[] = [
  { key: 'stop', label: '初始止损价', field: 'initial_stop_price' }, { key: 'target', label: '目标价', field: 'target_price' },
  { key: 'mae', label: '最大浮亏价 MAE', field: 'mae_price' }, { key: 'mfe', label: '最大浮盈价 MFE', field: 'mfe_price' },
];

/**
 * In-place quick edit of a history row: stop / target / MAE / MFE, rating, adherence, context, tags, the
 * screenshot gallery and notes. Fills and amounts are untouched (tradeToInput rebuilds the ledger input).
 */
export function QuickEdit({ trade, zen, onCancel, onSaved }: {
  trade: TradeDetail; zen: boolean; onCancel: () => void; onSaved: (updated: TradeDetail) => void;
}) {
  const split = splitTradeNotes(trade.notes_md);
  const [form, setForm] = useState<Form>(() => ({
    stop: trade.initial_stop_price ?? '', target: trade.target_price ?? '', mae: trade.mae_price ?? '', mfe: trade.mfe_price ?? '',
    grade: trade.grade, adherence: trade.plan_adherence, cycle: trade.market_cycle, alwaysIn: trade.always_in,
    setups: trade.setup_tags, mistakes: trade.mistake_tags, notes: split.notes,
  }));
  const [custom, setCustom] = useState({ setup: '', mistake: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gallery = useAttachmentGallery(trade.attachments);
  const lifetime = useEditorLifetime();

  if (zen) {
    return <div className="dz-quick dz-quick-private">
      <PrivacyEditNotice className="ix-notice" />
      <button type="button" className="ix-btn ix-btn-sm" onClick={onCancel}><X size={13} aria-hidden="true" />收起快编</button>
    </div>;
  }

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const toggle = (key: 'setups' | 'mistakes', tag: string) =>
    setForm((f) => ({ ...f, [key]: f[key].includes(tag) ? f[key].filter((t) => t !== tag) : [...f[key], tag] }));
  const addCustom = (kind: 'setup' | 'mistake') => {
    const value = custom[kind].trim();
    const key = kind === 'setup' ? 'setups' : 'mistakes';
    if (value && !form[key].includes(value)) toggle(key, value);
    setCustom((c) => ({ ...c, [kind]: '' }));
  };

  async function save(event?: FormEvent) {
    event?.preventDefault();
    const signal = lifetime.current;
    if (saving || !signal || signal.aborted) return;
    const problems: string[] = [];
    const galleryIssue = galleryProblem(gallery);
    if (galleryIssue) problems.push(galleryIssue);
    const input: TradeInput = { ...tradeToInput(trade) };
    // The ordered gallery is authoritative; the backend derives the cover from its first image.
    delete input.screenshot_attachment_id;
    input.attachments = gallery.toInputs();
    for (const { key, label, field } of priceFields) {
      const raw = form[key].trim();
      if (!raw) { delete input[field]; continue; }
      if (!parseDec(raw)) problems.push(`${label}不是有效数字。`);
      else input[field] = raw;
    }
    if (problems.length) { setError(problems.join(' ')); return; }
    input.grade = form.grade;
    input.plan_adherence = form.adherence;
    input.market_cycle = form.cycle;
    input.always_in = form.alwaysIn;
    input.setup_tags = form.setups;
    input.mistake_tags = form.mistakes;
    input.notes_md = `${form.notes.trim()}${split.tail ? `\n\n${split.tail}` : ''}`.trim();
    setSaving(true);
    setError(null);
    try {
      const result = await api.updateTrade(trade.id, input);
      if (signal.aborted) return;
      const updated = result.trades.find((t) => t.id === trade.id) ?? result.trades[0];
      if (!updated) throw new Error('保存结果为空，请刷新后核对。');
      onSaved(updated);
    } catch (e) {
      if (!signal.aborted) setError(errorText(e));
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void save(); } };

  return (
    <form className="dz-quick" onSubmit={save} onKeyDown={onKeyDown} noValidate aria-label={`内联快编 ${trade.symbol} ${trade.trading_day}`}>
      <section className="dz-tile" aria-labelledby={`dz-qe-price-${trade.id}`}>
        <h3 id={`dz-qe-price-${trade.id}`}>价格与风控</h3>
        <div className="dz-qe-grid">
          {priceFields.map(({ key, label }) => {
            const invalid = form[key].trim() !== '' && !parseDec(form[key]);
            return <label key={key} className="ix-field"><span>{label}</span>
              <input className="ix-input ix-num-input" inputMode="decimal" value={form[key]} aria-invalid={invalid || undefined}
                onChange={(e) => set(key, e.target.value.replace(/[,\s$]/g, ''))} /></label>;
          })}
        </div>
        <PriceRuler size="sm" direction={trade.direction} zen={zen}
          prices={{ entry: trade.avg_entry_price, exit: trade.avg_exit_price, stop: form.stop, target: form.target, mae: form.mae, mfe: form.mfe }} />
        <p className="ix-hint">止损改动后按首仓精算 1R 与实际 R（手填 R 保持不变）；改成交腿请用「编辑」。</p>
      </section>

      <section className="dz-tile" aria-labelledby={`dz-qe-review-${trade.id}`}>
        <h3 id={`dz-qe-review-${trade.id}`}>复盘属性</h3>
        <div className="ix-field"><span>单笔评级</span>
          <Segmented<Grade> label="单笔评级" size="sm" value={form.grade} onChange={(v) => set('grade', v)} options={[
            { value: 'A', label: 'A' }, { value: 'B', label: 'B' }, { value: 'C', label: 'C' }, { value: 'F', label: 'F 违纪' }, { value: 'NONE', label: '未评' }]} /></div>
        <div className="ix-field"><span>计划遵守度</span>
          <Segmented<PlanAdherence> label="计划遵守度" size="sm" value={form.adherence} onChange={(v) => set('adherence', v)} options={[
            { value: 'ON_PLAN', label: '按计划' }, { value: 'PARTIAL', label: '部分' }, { value: 'OFF_PLAN', label: '没按计划' }, { value: 'UNRATED', label: '免评' }]} /></div>
        <Chips label="市场周期" options={[...new Set([...marketCycles, ...(form.cycle ? [form.cycle] : [])])]} selected={form.cycle ? [form.cycle] : []}
          onToggle={(v) => set('cycle', form.cycle === v ? '' : v)} />
        <Chips label="Always-In" options={[...new Set([...alwaysInOptions, ...(form.alwaysIn ? [form.alwaysIn] : [])])]} selected={form.alwaysIn ? [form.alwaysIn] : []}
          onToggle={(v) => set('alwaysIn', form.alwaysIn === v ? '' : v)} />
        <Chips label="Setup" options={[...new Set([...commonSetups, ...form.setups])]} selected={form.setups} onToggle={(v) => toggle('setups', v)}>
          <CustomAdd placeholder="自定义 Setup，回车添加" label="添加自定义 Setup" value={custom.setup}
            onChange={(v) => setCustom((c) => ({ ...c, setup: v }))} onAdd={() => addCustom('setup')} />
        </Chips>
        <Chips label="错误标签" danger options={[...new Set([...commonMistakes, ...form.mistakes])]} selected={form.mistakes} onToggle={(v) => toggle('mistakes', v)}
          render={(v) => <>{v}{mistakeHint[v] && <small>{mistakeHint[v]}</small>}</>}>
          <CustomAdd placeholder="自定义错误，回车添加" label="添加自定义错误标签" value={custom.mistake}
            onChange={(v) => setCustom((c) => ({ ...c, mistake: v }))} onAdd={() => addCustom('mistake')} />
        </Chips>
      </section>

      <section className="dz-tile" aria-labelledby={`dz-qe-media-${trade.id}`}>
        <h3 id={`dz-qe-media-${trade.id}`}>多图胶片与笔记</h3>
        <AttachmentGalleryEditor gallery={gallery} compact label="交易截图" />
        <label className="ix-field"><span>复盘笔记 <em>Markdown · 入场自检保持不变</em></span>
          <textarea className="ix-textarea" value={form.notes} onChange={(e) => set('notes', e.target.value)} rows={6} /></label>
      </section>

      <div className="dz-quick-bar">
        {error && <ErrorBanner message={error} />}
        <span className="ix-quiet">Ctrl+Enter 保存 · 只改复盘字段，金额与成交腿保持原样</span>
        <button type="button" className="ix-btn ix-btn-sm" onClick={onCancel} disabled={saving}><X size={13} aria-hidden="true" />取消</button>
        <button type="submit" className="ix-btn ix-btn-primary ix-btn-sm" disabled={saving}>
          {saving ? <Loader2 size={13} className="ix-spin" aria-hidden="true" /> : <Save size={13} aria-hidden="true" />}保存快编</button>
      </div>
    </form>
  );
}

function Chips({ label, options, selected, onToggle, danger, render, children }: {
  label: string; options: readonly string[]; selected: string[]; onToggle: (v: string) => void; danger?: boolean; render?: (v: string) => ReactNode; children?: ReactNode;
}) {
  return (
    <fieldset className="ix-field">
      <legend>{label}</legend>
      <div className={`ix-chips${danger ? ' ix-chips-danger' : ''}`}>
        {options.map((o) => <button key={o} type="button" className="ix-chip" aria-pressed={selected.includes(o)} onClick={() => onToggle(o)}>{render ? render(o) : o}</button>)}
      </div>
      {children}
    </fieldset>
  );
}

function CustomAdd({ placeholder, label, value, onChange, onAdd }: { placeholder: string; label: string; value: string; onChange: (v: string) => void; onAdd: () => void }) {
  return (
    <div className="ix-inline-add">
      <input className="ix-input" placeholder={placeholder} aria-label={placeholder} value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onAdd(); } }} />
      <button type="button" className="ix-btn ix-btn-sm" aria-label={label} onClick={onAdd}><Plus size={14} aria-hidden="true" /></button>
    </div>
  );
}
