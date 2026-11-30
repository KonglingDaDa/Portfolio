import { useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, FormEvent, ReactNode } from 'react';
import { CheckCircle2, ListPlus, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { api } from '../../contracts/api';
import type { Direction, Grade, Instrument, PlanAdherence, TradeDetail, TradeInput, TradeSaveResult, TradeStyle, Workbook } from '../../contracts/types';
import { parseDec, toPlain } from '../statistics/shared/decimal';
import { fmtMoney, fmtPrice, fmtQty, fmtR, toneClass } from '../statistics/shared/format';
import { errorText } from '../statistics/shared/hooks';
import { alwaysInOptions, commonMistakes, commonSetups, marketCycles, mistakeHint, preEntryChecklist } from '../statistics/shared/labels';
import { isoToZoned, timeZones, tradingDayOf, zonedToISO } from '../statistics/shared/time';
import { DirectionBadge, ErrorBanner, Segmented } from '../statistics/shared/ui';
import { legsPreview, quickPreview, resolveInstrument } from './preview';
import type { LegDraft, Preview } from './preview';
import { imageFromClipboard, ScreenshotDrop, useScreenshot } from './Screenshot';

type Mode = 'QUICK' | 'EXECUTIONS';
interface Draft {
  workbookId: string; symbol: string; mode: Mode; direction: Direction; style: TradeStyle; zone: string;
  opened: string; closed: string; tradingDay: string;
  qty: string; entry: string; exit: string; stop: string; target: string; fees: string; mae: string; mfe: string;
  manualR: boolean; netPnl: string; realizedR: string; legs: LegDraft[];
  marketCycle: string; alwaysIn: string; setups: string[]; mistakes: string[]; adherence: PlanAdherence; grade: Grade;
  checklist: boolean[]; notes: string;
}

const checklistMarker = '<!-- entry-checklist -->';
let legSeq = 1;
const newLeg = (at: string, action: 'BUY' | 'SELL' = 'BUY'): LegDraft => ({ key: legSeq++, at, action, qty: '1', price: '', fee: '', note: '' });
const nowIn = (zone: string) => isoToZoned(new Date().toISOString(), zone).slice(0, 16);
const plain = (v: string | null | undefined) => { const d = parseDec(v); return d ? toPlain(d, 8) : ''; };

function blankDraft(base: Partial<Draft>): Draft {
  const zone = base.zone ?? 'America/New_York';
  return {
    workbookId: '', symbol: 'MES', mode: 'QUICK', direction: 'LONG', style: 'SWING', zone, opened: nowIn(zone), closed: '', tradingDay: '',
    qty: '1', entry: '', exit: '', stop: '', target: '', fees: '', mae: '', mfe: '', manualR: false, netPnl: '', realizedR: '',
    legs: [newLeg(nowIn(zone), 'BUY'), newLeg(nowIn(zone), 'SELL')], marketCycle: '', alwaysIn: '', setups: [], mistakes: [],
    adherence: 'UNRATED', grade: 'NONE', checklist: preEntryChecklist.map(() => false), notes: '', ...base,
  };
}

function splitNotes(md: string) {
  const at = md.indexOf(checklistMarker);
  if (at < 0) return { notes: md, checklist: preEntryChecklist.map(() => false) };
  const tail = md.slice(at);
  return { notes: md.slice(0, at).trimEnd(), checklist: preEntryChecklist.map((item) => tail.includes(`- [x] ${item}`)) };
}

function draftFromTrade(t: TradeDetail, zone: string): Draft {
  const { notes, checklist } = splitNotes(t.notes_md);
  const at = (iso: string | null) => (iso ? isoToZoned(iso, zone) : '');
  return blankDraft({
    workbookId: t.workbook_id, symbol: t.raw_symbol || t.symbol, mode: t.executions.length > 0 ? 'EXECUTIONS' : 'QUICK', direction: t.direction,
    style: t.trade_style, zone, opened: at(t.opened_at), closed: at(t.closed_at), qty: plain(t.total_qty), entry: plain(t.avg_entry_price),
    exit: plain(t.avg_exit_price), stop: plain(t.initial_stop_price), target: plain(t.target_price), fees: plain(t.total_fees), mae: plain(t.mae_price),
    mfe: plain(t.mfe_price), manualR: t.is_manual_r, netPnl: plain(t.net_pnl), realizedR: t.is_manual_r ? plain(t.realized_r) : '',
    legs: t.executions.length ? t.executions.map((e) => ({ key: legSeq++, at: at(e.executed_at), action: e.action, qty: plain(e.qty), price: plain(e.price), fee: plain(e.fee), note: e.leg_note }))
      : [newLeg(at(t.opened_at), t.direction === 'LONG' ? 'BUY' : 'SELL'), newLeg(at(t.closed_at), t.direction === 'LONG' ? 'SELL' : 'BUY')],
    marketCycle: t.market_cycle, alwaysIn: t.always_in, setups: t.setup_tags, mistakes: t.mistake_tags, adherence: t.plan_adherence, grade: t.grade, checklist, notes,
  });
}

interface Props {
  instruments: Instrument[]; workbooks: Workbook[]; defaultWorkbookId: string | null; zen: boolean;
  editing: TradeDetail | null; onDoneEditing: () => void; onSaved: (result: TradeSaveResult) => void;
}

export function ManualEntry({ instruments, workbooks, defaultWorkbookId, zen, editing, onDoneEditing, onSaved }: Props) {
  const openBooks = workbooks.filter((w) => !w.is_archived);
  const fallbackBook = defaultWorkbookId ?? openBooks.find((w) => w.kind === 'LIVE')?.id ?? openBooks[0]?.id ?? '';
  const [draft, setDraft] = useState<Draft>(() => blankDraft({ workbookId: fallbackBook }));
  const [customSetup, setCustomSetup] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shot = useScreenshot();
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (editing) { setDraft(draftFromTrade(editing, 'America/New_York')); shot.setExisting(editing.screenshot_attachment_id); setError(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  useEffect(() => {
    if (!draft.workbookId && fallbackBook) setDraft((d) => ({ ...d, workbookId: fallbackBook }));
  }, [fallbackBook, draft.workbookId]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const inst = useMemo(() => resolveInstrument(draft.symbol, instruments), [draft.symbol, instruments]);
  const toISO = (local: string) => (local ? zonedToISO(local, draft.zone) : null);
  const preview: Preview = draft.mode === 'QUICK'
    ? quickPreview({ inst, dir: draft.direction, qty: draft.qty, entry: draft.entry, exit: draft.exit, stop: draft.stop, target: draft.target,
      fees: draft.fees, manual: draft.manualR, netPnl: draft.netPnl, realizedR: draft.realizedR })
    : legsPreview(draft.legs, inst, draft.stop, draft.target, toISO);
  if (draft.mode === 'EXECUTIONS' && draft.manualR) preview.realizedR = draft.realizedR.trim() || null;
  const firstLegAt = draft.mode === 'EXECUTIONS' ? [...draft.legs].map((l) => toISO(l.at)).filter((v): v is string => v !== null).sort()[0] ?? null : toISO(draft.opened);
  const autoDay = tradingDayOf(firstLegAt, inst?.asset_class === 'FUTURES');
  const qtyDec = parseDec(draft.qty);
  const autoFee = inst && qtyDec ? `${toPlain(qtyDec, 4)} 手 × 2 边 × $${fmtPrice(inst.default_fee_per_unit)}` : null;

  function toggle(key: 'setups' | 'mistakes', tag: string) {
    setDraft((d) => ({ ...d, [key]: d[key].includes(tag) ? d[key].filter((t) => t !== tag) : [...d[key], tag] }));
  }
  function updateLeg(key: number, patch: Partial<LegDraft>) {
    setDraft((d) => ({ ...d, legs: d.legs.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
  }

  function buildInput(): { input: TradeInput | null; problems: string[] } {
    const problems: string[] = [];
    if (!draft.workbookId) problems.push('请选择工作表。');
    if (!inst) problems.push(`未识别品种「${draft.symbol}」，请在设置中添加或检查拼写。`);
    const input: TradeInput = { mode: draft.mode, workbook_id: draft.workbookId, symbol: draft.symbol.trim().toUpperCase(), trade_style: draft.style,
      plan_adherence: draft.adherence, grade: draft.grade };
    const opt = (key: 'initial_stop_price' | 'target_price' | 'mae_price' | 'mfe_price', raw: string, label: string) => {
      if (!raw.trim()) return;
      if (!parseDec(raw)) { problems.push(`${label}不是有效数字。`); return; }
      input[key] = raw.trim();
    };
    opt('initial_stop_price', draft.stop, '初始止损价');
    opt('target_price', draft.target, '目标价');
    opt('mae_price', draft.mae, 'MAE 价');
    opt('mfe_price', draft.mfe, 'MFE 价');
    if (draft.tradingDay) input.trading_day = draft.tradingDay;
    if (draft.marketCycle) input.market_cycle = draft.marketCycle;
    if (draft.alwaysIn) input.always_in = draft.alwaysIn;
    input.setup_tags = draft.setups;
    input.mistake_tags = draft.mistakes;
    const checked = preEntryChecklist.map((item, i) => `- [${draft.checklist[i] ? 'x' : ' '}] ${item}`).join('\n');
    input.notes_md = `${draft.notes.trim()}${draft.checklist.some(Boolean) ? `\n\n${checklistMarker}\n**入场前自检**\n${checked}` : ''}`.trim();
    if (shot.attachmentId) input.screenshot_attachment_id = shot.attachmentId;
    if (draft.manualR && draft.realizedR.trim()) {
      if (!parseDec(draft.realizedR)) problems.push('手填 R 不是有效数字。');
      else { input.realized_r = draft.realizedR.trim(); input.is_manual_r = true; }
    }
    if (draft.mode === 'QUICK') {
      const opened = toISO(draft.opened);
      if (!opened) problems.push('请填写开仓时间。'); else input.opened_at = opened;
      const closed = toISO(draft.closed);
      if (closed) { if (opened && closed < opened) problems.push('平仓时间早于开仓时间。'); input.closed_at = closed; }
      input.direction = draft.direction;
      for (const [key, raw, label] of [['total_qty', draft.qty, '手数'], ['avg_entry_price', draft.entry, '入场价'], ['avg_exit_price', draft.exit, '出场价']] as const) {
        if (!raw.trim()) continue;
        if (!parseDec(raw)) problems.push(`${label}不是有效数字。`); else input[key] = raw.trim();
      }
      if (preview.fees) input.total_fees = draft.fees.trim() || preview.fees;
      if (draft.manualR) {
        if (draft.netPnl.trim()) { if (!parseDec(draft.netPnl)) problems.push('净盈亏不是有效数字。'); else input.net_pnl = draft.netPnl.trim(); }
        if (!input.net_pnl && !(input.avg_entry_price && input.avg_exit_price && input.total_qty)) problems.push('手填模式需填写净盈亏，或填写手数与进出场价。');
      } else if (!(input.avg_entry_price && input.avg_exit_price && input.total_qty)) {
        problems.push('自动模式需填写手数、入场价与出场价（或切换到「直接手填净盈亏 & R」）。');
      }
    } else {
      const legs = draft.legs.filter((l) => l.qty.trim() || l.price.trim());
      if (legs.length === 0) problems.push('请至少添加一条成交明细。');
      input.execution_legs = legs.map((l, i) => {
        const at = toISO(l.at);
        if (!at || !parseDec(l.qty) || !parseDec(l.price)) problems.push(`第 ${i + 1} 条成交缺少时间、手数或价格。`);
        if (l.fee.trim() && !parseDec(l.fee)) problems.push(`第 ${i + 1} 条成交手续费无效。`);
        return { executed_at: at ?? '', action: l.action, qty: l.qty.trim(), price: l.price.trim(), ...(l.fee.trim() ? { fee: l.fee.trim() } : {}), ...(l.note.trim() ? { leg_note: l.note.trim() } : {}) };
      });
    }
    return { input: problems.length ? null : input, problems };
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (saving) return;
    const { input, problems } = buildInput();
    if (!input) { setError(problems.join(' ')); return; }
    setSaving(true);
    setError(null);
    try {
      const result = editing ? await api.updateTrade(editing.id, input) : await api.createTrade(input);
      onSaved(result);
      if (editing) onDoneEditing();
      setDraft((d) => blankDraft({ workbookId: d.workbookId, symbol: d.symbol, zone: d.zone, style: d.style, mode: d.mode, direction: d.direction }));
      shot.clear();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  const onPaste = (event: ClipboardEvent) => {
    const file = imageFromClipboard(event);
    if (file) { event.preventDefault(); void shot.upload(file); }
  };

  return (
    <form ref={formRef} className="ix-entry" onSubmit={submit} onPaste={onPaste} noValidate
      onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void submit(); } }}>
      {editing && <div className="ix-notice ix-edit-banner">
        正在编辑 {editing.symbol} · {editing.trading_day} 的交易（ID {editing.id.slice(0, 10)}…）
        <button type="button" className="ix-btn ix-btn-sm" onClick={() => { onDoneEditing(); setDraft(blankDraft({ workbookId: fallbackBook })); shot.clear(); }}>放弃编辑</button>
      </div>}

      <InstrumentBar inst={inst} symbol={draft.symbol} />

      <div className="ix-entry-grid">
        <div className="ix-entry-col">
          <section className="ix-card" aria-labelledby="ix-basic">
            <div className="ix-card-head">
              <h2 id="ix-basic">基本信息</h2>
              <Segmented<Mode> label="录单模式" size="sm" value={draft.mode} onChange={(mode) => set('mode', mode)} options={[
                { value: 'QUICK', label: '快速录单 QUICK' }, { value: 'EXECUTIONS', label: '分批成交 EXECUTIONS' }]} />
            </div>
            <div className="ix-form-grid">
              <label className="ix-field"><span>工作表</span>
                <select className="ix-select" value={draft.workbookId} onChange={(e) => set('workbookId', e.target.value)} required>
                  {openBooks.length === 0 && <option value="">暂无工作表</option>}
                  {openBooks.map((w) => <option key={w.id} value={w.id}>{w.name} · {w.kind}</option>)}
                </select></label>
              <label className="ix-field"><span>品种 <em>可含合约月份，如 MESZ6</em></span>
                <input className="ix-input" list="ix-instruments" value={draft.symbol} autoComplete="off" spellCheck={false} required
                  onChange={(e) => set('symbol', e.target.value.toUpperCase())} />
                <datalist id="ix-instruments">{instruments.filter((i) => i.is_active).map((i) => <option key={i.symbol} value={i.symbol}>{i.name}</option>)}</datalist></label>
              {draft.mode === 'QUICK' && <div className="ix-field"><span>方向</span>
                <Segmented<Direction> label="方向" value={draft.direction} onChange={(v) => set('direction', v)} options={[
                  { value: 'LONG', label: '↗ 做多' }, { value: 'SHORT', label: '↘ 做空' }]} /></div>}
              <div className="ix-field"><span>交易风格</span>
                <Segmented<TradeStyle> label="交易风格" value={draft.style} onChange={(v) => set('style', v)} options={[
                  { value: 'SWING', label: 'SWING 波段' }, { value: 'SCALP', label: 'SCALP 剥头皮' }]} /></div>
              <label className="ix-field"><span>时间时区</span>
                <select className="ix-select" value={draft.zone} onChange={(e) => set('zone', e.target.value)}>
                  {timeZones.map((z) => <option key={z.value} value={z.value}>{z.label}</option>)}
                </select></label>
              {draft.mode === 'QUICK' && <>
                <label className="ix-field"><span>开仓时间</span>
                  <input className="ix-input" type="datetime-local" step="1" value={draft.opened} onChange={(e) => set('opened', e.target.value)} required /></label>
                <label className="ix-field"><span>平仓时间 <em>留空 = 同开仓</em></span>
                  <input className="ix-input" type="datetime-local" step="1" value={draft.closed} min={draft.opened} onChange={(e) => set('closed', e.target.value)} /></label>
              </>}
              <label className="ix-field"><span>交易日 <em>{autoDay ? `自动：${autoDay}` : '按开仓时间自动计算'}</em></span>
                <input className="ix-input" type="date" value={draft.tradingDay} onChange={(e) => set('tradingDay', e.target.value)} aria-describedby="ix-day-hint" />
                <small id="ix-day-hint" className="ix-hint">期货 18:00 ET 之后开仓计入下一交易日；仅在需要时手动覆盖。</small></label>
            </div>
          </section>

          {draft.mode === 'EXECUTIONS' && <LegsEditor legs={draft.legs} inst={inst} onChange={updateLeg}
            onAdd={() => setDraft((d) => ({ ...d, legs: [...d.legs, newLeg(d.legs.at(-1)?.at ?? nowIn(d.zone), d.legs.at(-1)?.action ?? 'BUY')] }))}
            onRemove={(key) => setDraft((d) => ({ ...d, legs: d.legs.filter((l) => l.key !== key) }))} />}

          <section className="ix-card" aria-labelledby="ix-risk">
            <div className="ix-card-head">
              <div><h2 id="ix-risk">价格、风险与盈亏比 (R)</h2>
                <p className="ix-card-sub">{draft.manualR ? '手填模式：净盈亏与 R 由你直接录入（is_manual_r）。' : '自动模式：按初始止损精算 1R，后端用定点数落库。'}</p></div>
              <label className="ix-switch"><input type="checkbox" role="switch" checked={draft.manualR} onChange={(e) => set('manualR', e.target.checked)} />
                <span>直接手填净盈亏 &amp; R</span></label>
            </div>
            <div className="ix-form-grid ix-form-grid-4">
              {draft.mode === 'QUICK' && <>
                <NumField label="手数" value={draft.qty} onChange={(v) => set('qty', v)} />
                <NumField label="入场均价" value={draft.entry} onChange={(v) => set('entry', v)} />
                <NumField label="出场均价" value={draft.exit} onChange={(v) => set('exit', v)} />
                <NumField label="手续费合计 $" hint={draft.fees ? undefined : autoFee ? `自动 ${autoFee}` : undefined} value={draft.fees} placeholder={preview.fees ?? ''} onChange={(v) => set('fees', v)} />
              </>}
              <NumField label="初始止损价" hint="用于计算 1R" value={draft.stop} onChange={(v) => set('stop', v)} />
              <NumField label="目标价" hint="计划盈亏比" value={draft.target} onChange={(v) => set('target', v)} />
              <NumField label="最大浮亏价 MAE" value={draft.mae} onChange={(v) => set('mae', v)} />
              <NumField label="最大浮盈价 MFE" value={draft.mfe} onChange={(v) => set('mfe', v)} />
              {draft.manualR && <>
                {draft.mode === 'QUICK' && <NumField label="净盈亏 $（扣费后）" value={draft.netPnl} onChange={(v) => set('netPnl', v)} />}
                <NumField label="Realized R" hint="留空 = 计入缺 R 单" value={draft.realizedR} onChange={(v) => set('realizedR', v)} />
              </>}
            </div>
            <PreviewStrip preview={preview} zen={zen} manual={draft.manualR} />
          </section>
        </div>

        <aside className="ix-entry-col" aria-label="复盘属性">
          <section className="ix-card" aria-labelledby="ix-review">
            <div className="ix-card-head"><h2 id="ix-review">复盘属性</h2></div>
            <ChipGroup label="市场周期 (Al Brooks)" options={marketCycles} selected={draft.marketCycle ? [draft.marketCycle] : []}
              onToggle={(v) => set('marketCycle', draft.marketCycle === v ? '' : v)} />
            <ChipGroup label="Always-In 方向" options={alwaysInOptions} selected={draft.alwaysIn ? [draft.alwaysIn] : []}
              onToggle={(v) => set('alwaysIn', draft.alwaysIn === v ? '' : v)} />
            <ChipGroup label="Setup（可多选）" options={[...new Set([...commonSetups, ...draft.setups])]} selected={draft.setups} onToggle={(v) => toggle('setups', v)}>
              <div className="ix-inline-add">
                <input className="ix-input" placeholder="自定义 Setup，回车添加" value={customSetup} onChange={(e) => setCustomSetup(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const v = customSetup.trim(); if (v && !draft.setups.includes(v)) toggle('setups', v); setCustomSetup(''); } }} />
                <button type="button" className="ix-btn ix-btn-sm" aria-label="添加自定义 Setup"
                  onClick={() => { const v = customSetup.trim(); if (v && !draft.setups.includes(v)) toggle('setups', v); setCustomSetup(''); }}><Plus size={14} aria-hidden="true" /></button>
              </div>
            </ChipGroup>
            <ChipGroup label="常见错误标签" options={commonMistakes} selected={draft.mistakes} onToggle={(v) => toggle('mistakes', v)} danger
              render={(v) => <>{v}<small>{mistakeHint[v]}</small></>} />
            <div className="ix-field"><span>计划遵守度</span>
              <Segmented<PlanAdherence> label="计划遵守度" size="sm" value={draft.adherence} onChange={(v) => set('adherence', v)} options={[
                { value: 'ON_PLAN', label: '按计划' }, { value: 'PARTIAL', label: '部分' }, { value: 'OFF_PLAN', label: '没按计划' }, { value: 'UNRATED', label: '免评' }]} /></div>
            <div className="ix-field"><span>单笔评级</span>
              <Segmented<Grade> label="单笔评级" value={draft.grade} onChange={(v) => set('grade', v)} options={[
                { value: 'A', label: 'A' }, { value: 'B', label: 'B' }, { value: 'C', label: 'C' }, { value: 'F', label: 'F 违纪' }, { value: 'NONE', label: '未评' }]} /></div>
            <fieldset className="ix-checklist">
              <legend>入场前纪律自检 <em>{draft.checklist.filter(Boolean).length}/{preEntryChecklist.length}</em></legend>
              {preEntryChecklist.map((item, i) => <label key={item} className="ix-check">
                <input type="checkbox" checked={draft.checklist[i] ?? false} onChange={(e) => set('checklist', draft.checklist.map((v, j) => (j === i ? e.target.checked : v)))} />{item}</label>)}
            </fieldset>
            <label className="ix-field"><span>交易笔记 <em>Markdown</em></span>
              <textarea className="ix-textarea" value={draft.notes} onChange={(e) => set('notes', e.target.value)} placeholder="信号 K、入场理由、管理过程、离场原因…" /></label>
            <ScreenshotDrop shot={shot.shot} onFile={(f) => void shot.upload(f)} onClear={shot.clear} />
          </section>
        </aside>
      </div>

      <div className="ix-submitbar">
        <div className="ix-submit-summary" aria-live="polite">
          {preview.direction && <DirectionBadge direction={preview.direction} />}
          <span>净盈亏 <b className={toneClass(preview.net)}>{fmtMoney(preview.net, zen)}</b></span>
          <span>Realized <b className={toneClass(preview.realizedR)}>{fmtR(preview.realizedR)}</b></span>
          <span className="ix-quiet">Ctrl+Enter 保存</span>
        </div>
        {error && <ErrorBanner message={error} />}
        <button type="submit" className="ix-btn ix-btn-primary" disabled={saving}>
          {saving ? <Loader2 size={15} className="ix-spin" aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}{editing ? '保存修改' : '保存交易'}</button>
      </div>
    </form>
  );
}

function InstrumentBar({ inst, symbol }: { inst: Instrument | null; symbol: string }) {
  if (!inst) return <div className="ix-instbar is-unknown" role="status">未识别品种 <b>{symbol || '—'}</b>：请在「设置与数据中心 → 品种表」添加，或检查拼写。</div>;
  const tickValue = (() => { const t = parseDec(inst.tick_size), m = parseDec(inst.multiplier); return t && m ? toPlain({ v: t.v * m.v, s: t.s + m.s }, 4) : null; })();
  return (
    <dl className="ix-instbar" aria-label="品种参数">
      <div><dt>品种</dt><dd><b>{inst.symbol}</b> {inst.name}{symbol.toUpperCase() !== inst.symbol && <span className="ix-tag">合约 {symbol.toUpperCase()}</span>}</dd></div>
      <div><dt>类别</dt><dd>{inst.asset_class}</dd></div>
      <div><dt>合约乘数</dt><dd>× {fmtQty(inst.multiplier)}</dd></div>
      <div><dt>Tick Size</dt><dd>{fmtPrice(inst.tick_size)}{tickValue && <small> = ${tickValue}/tick</small>}</dd></div>
      <div><dt>默认手续费</dt><dd>${fmtPrice(inst.default_fee_per_unit)} /手/边</dd></div>
      <div><dt>币种</dt><dd>{inst.currency}</dd></div>
    </dl>
  );
}

function NumField({ label, value, onChange, hint, placeholder }: { label: string; value: string; onChange: (v: string) => void; hint?: string | undefined; placeholder?: string }) {
  const invalid = value.trim() !== '' && !parseDec(value);
  return (
    <label className="ix-field"><span>{label}{hint && <em>{hint}</em>}</span>
      <input className="ix-input ix-num-input" inputMode="decimal" value={value} placeholder={placeholder} aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value.replace(/[,\s$]/g, ''))} /></label>
  );
}

function ChipGroup({ label, options, selected, onToggle, danger, render, children }: {
  label: string; options: readonly string[]; selected: string[]; onToggle: (v: string) => void; danger?: boolean; render?: (v: string) => ReactNode; children?: ReactNode;
}) {
  return (
    <div className="ix-field" role="group" aria-label={label}>
      <span>{label}</span>
      <div className={`ix-chips${danger ? ' ix-chips-danger' : ''}`}>
        {options.map((o) => <button key={o} type="button" className="ix-chip" aria-pressed={selected.includes(o)} onClick={() => onToggle(o)}>{render ? render(o) : o}</button>)}
      </div>
      {children}
    </div>
  );
}

function PreviewStrip({ preview, zen, manual }: { preview: Preview; zen: boolean; manual: boolean }) {
  return (
    <div className="ix-preview">
      <dl>
        <div><dt>毛盈亏</dt><dd className={toneClass(preview.gross)}>{fmtMoney(preview.gross, zen)}</dd></div>
        <div><dt>手续费</dt><dd>{fmtMoney(preview.fees, zen, false)}</dd></div>
        <div><dt>净盈亏</dt><dd className={toneClass(preview.net)}>{fmtMoney(preview.net, zen)}</dd></div>
        <div><dt>1R 风险 $</dt><dd>{manual ? '手填' : fmtMoney(preview.risk1R, zen, false)}</dd></div>
        <div><dt>止损距离</dt><dd>{preview.stopTicks ? `${preview.stopTicks} ticks` : '—'}</dd></div>
        <div><dt>计划 R</dt><dd>{fmtR(preview.plannedR)}</dd></div>
        <div><dt>实际 R</dt><dd className={toneClass(preview.realizedR)}>{fmtR(preview.realizedR)}</dd></div>
      </dl>
      {preview.warnings.map((w) => <p key={w} className="ix-notice">{w}</p>)}
      {!manual && !preview.risk1R && <p className="ix-hint">未填初始止损时 Realized R 为空，统计里会计入「缺 R 单」。</p>}
    </div>
  );
}

function LegsEditor({ legs, inst, onChange, onAdd, onRemove }: {
  legs: LegDraft[]; inst: Instrument | null; onChange: (key: number, patch: Partial<LegDraft>) => void; onAdd: () => void; onRemove: (key: number) => void;
}) {
  return (
    <section className="ix-card" aria-labelledby="ix-legs">
      <div className="ix-card-head">
        <div><h2 id="ix-legs"><ListPlus size={17} aria-hidden="true" />分批成交明细</h2>
          <p className="ix-card-sub">首条成交决定方向；同向为加仓，反向为减仓/平仓。手续费留空 = 默认 ${inst ? fmtPrice(inst.default_fee_per_unit) : '—'} × 手数。</p></div>
        <button type="button" className="ix-btn ix-btn-sm" onClick={onAdd}><Plus size={14} aria-hidden="true" />添加一腿</button>
      </div>
      <section className="ix-table-wrap" aria-label="成交明细编辑">
        <table className="ix-table ix-legs-table">
          <thead><tr><th scope="col">#</th><th scope="col">成交时间</th><th scope="col">方向</th><th scope="col" className="ix-num">手数</th>
            <th scope="col" className="ix-num">价格</th><th scope="col" className="ix-num">手续费 $</th><th scope="col">备注</th><th scope="col"><span className="ix-visually-hidden">操作</span></th></tr></thead>
          <tbody>
            {legs.map((l, i) => <tr key={l.key}>
              <td className="ix-muted">{i + 1}</td>
              <td><input className="ix-input" type="datetime-local" step="1" aria-label={`第 ${i + 1} 腿时间`} value={l.at} onChange={(e) => onChange(l.key, { at: e.target.value })} /></td>
              <td><Segmented<'BUY' | 'SELL'> label={`第 ${i + 1} 腿方向`} size="sm" value={l.action} onChange={(action) => onChange(l.key, { action })}
                options={[{ value: 'BUY', label: 'BUY' }, { value: 'SELL', label: 'SELL' }]} /></td>
              <td><input className="ix-input ix-num-input" inputMode="decimal" aria-label={`第 ${i + 1} 腿手数`} value={l.qty} onChange={(e) => onChange(l.key, { qty: e.target.value })} /></td>
              <td><input className="ix-input ix-num-input" inputMode="decimal" aria-label={`第 ${i + 1} 腿价格`} value={l.price} onChange={(e) => onChange(l.key, { price: e.target.value })} /></td>
              <td><input className="ix-input ix-num-input" inputMode="decimal" aria-label={`第 ${i + 1} 腿手续费`} placeholder="默认" value={l.fee} onChange={(e) => onChange(l.key, { fee: e.target.value })} /></td>
              <td><input className="ix-input" aria-label={`第 ${i + 1} 腿备注`} value={l.note} onChange={(e) => onChange(l.key, { note: e.target.value })} /></td>
              <td><button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" aria-label={`删除第 ${i + 1} 腿`} disabled={legs.length <= 1} onClick={() => onRemove(l.key)}><Trash2 size={14} aria-hidden="true" /></button></td>
            </tr>)}
          </tbody>
        </table>
      </section>
    </section>
  );
}

export function SavedCard({ result, zen, onOpenDay, onHistory }: { result: TradeSaveResult; zen: boolean; onOpenDay: (day: string) => void; onHistory: () => void }) {
  return (
    <div className="ix-success" role="status">
      <CheckCircle2 size={17} aria-hidden="true" />
      <b>已保存 {result.trades.length} 笔交易</b>
      {result.trades.map((t) => <span key={t.id} className="ix-saved-item">
        {t.symbol} · {t.trading_day} · <DirectionBadge direction={t.direction} /> <b className={toneClass(t.net_pnl)}>{fmtMoney(t.net_pnl, zen)}</b> · <b className={toneClass(t.realized_r)}>{fmtR(t.realized_r)}</b>
        <button type="button" className="ix-link" onClick={() => onOpenDay(t.trading_day)}>去复盘该日</button>
      </span>)}
      <button type="button" className="ix-link" onClick={onHistory}>查看交易历史</button>
    </div>
  );
}
