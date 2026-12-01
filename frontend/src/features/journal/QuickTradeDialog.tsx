import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowDownRight, ArrowUpRight, Loader2, Plus } from 'lucide-react';
import { api } from '../../contracts/api';
import type { Direction, Grade, Instrument, PlanAdherence, TradeDetail, TradeInput, TradeStyle } from '../../contracts/types';
import { quickPreview } from '../entry/preview';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import { easternToISO, isDecimalText, money } from './format';
import { AttachmentGalleryEditor, attachmentItems, inputsOf, mergeDrafts, useGalleryUploads } from './JournalGallery';
import type { GalleryDraft, GalleryItem } from './JournalGallery';
import { ADHERENCE_META, describeError, GRADES, isAbort } from './labels';
import { NoteEditor } from './NoteEditor';
import { pastedImages } from './paste';
import { CloseButton, Modal, Notice } from './ui';

interface Props {
  zen: boolean;
  workbookId: string;
  workbookName: string;
  defaultDay: string;
  onClose: () => void;
  onCreated: (trades: TradeDetail[]) => void;
  onGallery: (items: GalleryItem[], index: number) => void;
}

const blank = (day: string) => ({
  day, time: '09:30', symbol: '', direction: 'LONG' as Direction, style: 'SWING' as TradeStyle, net: '', r: '', qty: '', entry: '', exit: '', stop: '', fees: '',
  grade: 'NONE' as Grade, adherence: 'UNRATED' as PlanAdherence, setup: '', notes: '', shots: [] as GalleryDraft[],
});

/** Fast in-place entry (QUICK mode) into the current workbook. */
export function QuickTradeDialog({ zen, workbookId, workbookName, defaultDay, onClose, onCreated, onGallery }: Props) {
  const titleId = useId();
  const [form, setForm] = useState(() => blank(defaultDay));
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const uploads = useGalleryUploads((added) => setForm((current) => ({ ...current, shots: mergeDrafts(current.shots, added) })), 'ENTRY');
  const lifetime = useEditorLifetime();
  const preview = quickPreview({ inst: instruments.find((i) => i.symbol === form.symbol) ?? null, dir: form.direction,
    qty: form.qty, entry: form.entry, exit: form.exit, stop: form.stop, target: '', fees: form.fees, netPnl: form.net.trim() || null, manualR: form.r });

  useEffect(() => {
    const controller = new AbortController();
    api.listInstruments(controller.signal).then((list) => {
      if (controller.signal.aborted) return;
      const active = list.filter((entry) => entry.is_active);
      setInstruments(active);
      setForm((current) => current.symbol ? current : { ...current, symbol: active[0]?.symbol ?? '' });
    }, (reason: unknown) => { if (!isAbort(reason)) setError(describeError(reason, '读取品种表')); });
    return () => controller.abort();
  }, []);

  const set = <K extends keyof ReturnType<typeof blank>>(key: K, value: ReturnType<typeof blank>[K]) => setForm((current) => ({ ...current, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const signal = lifetime.current;
    if (saving || !signal || signal.aborted) return;
    setError(null);
    const decimals: [string, string][] = [['净盈亏', form.net], ['盈亏比 R', form.r], ['手数', form.qty], ['入场价', form.entry], ['出场价', form.exit], ['止损价', form.stop], ['手续费', form.fees]];
    const bad = decimals.find(([, value]) => value.trim() !== '' && !isDecimalText(value));
    if (bad) { setError(`${bad[0]}必须是普通十进制数字（如 -93.25）。`); return; }
    const hasPrices = form.qty.trim() && form.entry.trim() && form.exit.trim();
    if (!form.net.trim() && !hasPrices) { setError('请填写净盈亏，或同时填写手数、入场价与出场价由系统计算。'); return; }
    const input: TradeInput = {
      mode: 'QUICK', workbook_id: workbookId, symbol: form.symbol, trade_style: form.style, direction: form.direction,
      opened_at: easternToISO(form.day, form.time), grade: form.grade, plan_adherence: form.adherence, notes_md: form.notes,
      setup_tags: form.setup.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
      ...(form.net.trim() ? { net_pnl: form.net.trim() } : {}),
      ...(form.r.trim() ? { realized_r: form.r.trim(), is_manual_r: true } : {}),
      ...(form.qty.trim() ? { total_qty: form.qty.trim() } : {}),
      ...(form.entry.trim() ? { avg_entry_price: form.entry.trim() } : {}),
      ...(form.exit.trim() ? { avg_exit_price: form.exit.trim() } : {}),
      ...(form.stop.trim() ? { initial_stop_price: form.stop.trim() } : {}),
      ...(form.fees.trim() ? { total_fees: form.fees.trim() } : {}),
      ...(form.shots.length ? { attachments: inputsOf(form.shots) } : {}),
    };
    setSaving(true);
    try {
      const result = await api.createTrade(input);
      if (!signal.aborted) onCreated(result.trades);
    } catch (reason) {
      if (!signal.aborted) setError(describeError(reason, '保存交易'));
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  return <Modal open onClose={onClose} labelledBy={titleId} className="jr-modal-md">
    <form className="jr-modal-body" onSubmit={(event) => void submit(event)} onPaste={(event) => {
      if (event.defaultPrevented) return;
      const files = pastedImages(event);
      if (files.length) { event.preventDefault(); uploads.addFiles(files); }
    }}>
      <header className="jr-modal-head">
        <div><h1 id={titleId}>在「{workbookName}」记一笔</h1></div>
        <CloseButton onClick={onClose} />
      </header>
      <div className="jr-form-grid">
        <label className="jr-field"><span className="jr-field-label">日期</span><input type="date" required value={form.day} onChange={(e) => set('day', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">开仓时间（美东）</span><input type="time" required value={form.time} onChange={(e) => set('time', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">品种</span>
          <select required value={form.symbol} onChange={(e) => set('symbol', e.target.value)}>
            {instruments.length === 0 && <option value="">（无可用品种）</option>}
            {instruments.map((entry) => <option key={entry.symbol} value={entry.symbol}>{entry.symbol} · {entry.name}</option>)}
          </select>
        </label>
        <fieldset className="jr-field"><legend className="jr-field-label">方向</legend>
          <div className="jr-seg">
            <button type="button" aria-pressed={form.direction === 'LONG'} data-tone="positive" onClick={() => set('direction', 'LONG')}><ArrowUpRight size={14} aria-hidden="true" />做多</button>
            <button type="button" aria-pressed={form.direction === 'SHORT'} data-tone="negative" onClick={() => set('direction', 'SHORT')}><ArrowDownRight size={14} aria-hidden="true" />做空</button>
          </div>
        </fieldset>
        <fieldset className="jr-field"><legend className="jr-field-label">风格</legend>
          <div className="jr-seg">
            {(['SWING', 'SCALP'] as const).map((style) => <button key={style} type="button" aria-pressed={form.style === style} onClick={() => set('style', style)}>{style}</button>)}
          </div>
        </fieldset>
        <label className="jr-field"><span className="jr-field-label">净盈亏（$）</span><input inputMode="decimal" placeholder="-93.25" value={form.net} onChange={(e) => set('net', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">盈亏比 Realized R（手填）</span><input inputMode="decimal" placeholder="1.5" value={form.r} onChange={(e) => set('r', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">手数</span><input inputMode="decimal" value={form.qty} onChange={(e) => set('qty', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">入场均价</span><input inputMode="decimal" value={form.entry} onChange={(e) => set('entry', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">出场均价</span><input inputMode="decimal" value={form.exit} onChange={(e) => set('exit', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">初始止损</span><input inputMode="decimal" value={form.stop} onChange={(e) => set('stop', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">手续费合计（$）</span><input name="total_fees" inputMode="decimal" value={form.fees} onChange={(e) => set('fees', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">评级</span>
          <select value={form.grade} onChange={(e) => set('grade', e.target.value as Grade)}>{GRADES.map((grade) => <option key={grade} value={grade}>{grade === 'NONE' ? '未评' : grade}</option>)}</select>
        </label>
        <label className="jr-field"><span className="jr-field-label">计划一致性</span>
          <select value={form.adherence} onChange={(e) => set('adherence', e.target.value as PlanAdherence)}>
            {(Object.keys(ADHERENCE_META) as PlanAdherence[]).map((key) => <option key={key} value={key}>{ADHERENCE_META[key].label}</option>)}
          </select>
        </label>
        <label className="jr-field jr-span-2"><span className="jr-field-label">Setup 标签（逗号分隔）</span><input value={form.setup} onChange={(e) => set('setup', e.target.value)} placeholder="Second Entry, Double Bottom" /></label>
      </div>
      <p className="jr-hint">留空净盈亏时按手数与进出场价核算；未填写手续费时按品种双边费率扣费。净盈亏与实际 R 可独立手填。</p>
      {preview.net !== null && <p className="jr-hint" role="status">预计手续费 {money(preview.fees, zen)} · 净盈亏 {money(preview.net, zen, true)}</p>}
      <AttachmentGalleryEditor label="交易截图" items={form.shots} onItemsChange={(shots) => set('shots', shots)} uploads={uploads}
        onOpen={(index) => onGallery(attachmentItems(form.shots, (i) => `${form.symbol || '新交易'} · ${form.day} · 第 ${i + 1} 张`), index)} />
      <NoteEditor label="笔记" value={form.notes} onChange={(notes) => set('notes', notes)} rows={4} />
      {error && <Notice tone="error">{error}</Notice>}
      <footer className="jr-modal-foot">
        <button type="button" className="jr-btn" onClick={onClose}>取消</button>
        <button type="submit" className="jr-btn jr-btn-primary" disabled={saving || !form.symbol || uploads.pending > 0}>
          {saving ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}保存到工作表
        </button>
      </footer>
    </form>
  </Modal>;
}
