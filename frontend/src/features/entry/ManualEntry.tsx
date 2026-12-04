import { useEffect, useMemo, useState } from 'react';
import type { ClipboardEvent, FormEvent, ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Images, Loader2, Plus, Save } from 'lucide-react';
import { AttachmentGalleryEditor } from '../../components/attachments/AttachmentGalleryEditor';
import { galleryProblem, imagesFromClipboard, useAttachmentGallery } from '../../components/attachments/gallery';
import { InfoTip } from '../../components/ui/InfoTip';
import { PriceRuler, priceRulerIssues } from '../../components/ui/PriceRuler';
import { api } from '../../contracts/api';
import { CloseOutcomeSelect } from '../../components/trade/CloseOutcomePill';
import type { CloseOutcome, Direction, Grade, Instrument, PlanAdherence, RedLines, TradeDetail, TradeInput, TradeSaveResult, TradeStyle, Workbook } from '../../contracts/types';
import { Markdown } from '../journal/Markdown';
import { mergeTagOptions, usePlaybookTags } from '../journal/playbookTags';
import { cmp, parseDec, sub, toPlain } from '../statistics/shared/decimal';
import { PrivacyEditNotice } from '../statistics/shared/PrivacyEditNotice';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import { fmtMoney, fmtPrice, fmtQty, fmtR, toneClass } from '../statistics/shared/format';
import { errorText } from '../statistics/shared/hooks';
import { alwaysInOptions, commonMistakes, commonSetups, marketCycles, mistakeHint, preEntryChecklist } from '../statistics/shared/labels';
import { isoToZoned, timeZones, tradingDayOf, zonedToISO } from '../statistics/shared/time';
import { DirectionBadge, ErrorBanner, Segmented } from '../statistics/shared/ui';
import { legBalance, LegsEditor, RiskGuard } from './EntryParts';
import { FAVORITE_SYMBOLS, readEntryMemory, readRecentSymbols, rememberEntry, shiftWall } from './memory';
import { legsPreview, quickPreview, resolveInstrument } from './preview';
import type { LegDraft, Preview } from './preview';

type Mode = 'QUICK' | 'EXECUTIONS';
interface Draft {
  workbookId: string; symbol: string; mode: Mode; direction: Direction; style: TradeStyle; zone: string; zoneEdited?: boolean;
  opened: string; openedEdited?: boolean; closed: string; closedEdited?: boolean; tradingDay: string;
  qty: string; entry: string; exit: string; stop: string; target: string; fees: string; mae: string; mfe: string;
  manualNet: boolean; manualR: boolean; netPnl: string; realizedR: string; legs: LegDraft[];
  marketCycle: string; alwaysIn: string; setups: string[]; mistakes: string[]; adherence: PlanAdherence; grade: Grade;
  /** Schema v4 平仓结果; only sent for a closed (flat) trade. */
  outcome: CloseOutcome;
  checklist: boolean[]; notes: string;
  /** Trade review meta (schema v3): 经验总结 and execution facets, all optional. */
  lesson: string; signalBar: string; entryOrder: string; openType: string;
}

/** Market context carried into the next trade by "保留盘面背景继续记下一笔". */
export interface EntrySeed {
  workbookId: string; symbol: string; direction: Direction; style: TradeStyle; mode: Mode; zone: string;
  /** Wall clock in `zone` where the next trade starts (the previous close). */
  at: string; marketCycle: string; alwaysIn: string;
  /** Pending-order levels handed over from #agent (decimal strings); never auto-submitted. */
  entry?: string; stop?: string; target?: string;
  /** #agent pending-order type (入场方式 facet code) and plan notes; notes are never set in privacy mode. */
  entryOrder?: string; notes?: string;
}

const checklistMarker = '<!-- entry-checklist -->';
let legSeq = 1;
const newLeg = (at: string, action: 'BUY' | 'SELL' = 'BUY', qty = '1'): LegDraft => ({ key: legSeq++, at, action, qty, price: '', fee: '', note: '' });
const nowIn = (zone: string) => isoToZoned(new Date().toISOString(), zone).slice(0, 16);
const plain = (v: string | null | undefined) => v ?? '';
const opposite = (a: 'BUY' | 'SELL') => (a === 'BUY' ? 'SELL' : 'BUY');

// Stored as stable codes (backup fixtures use STRONG / STOP / TREND); labels are display only.
const signalBarOptions = ['STRONG', 'AVERAGE', 'WEAK'] as const;
const entryOrderOptions = ['STOP', 'LIMIT', 'MARKET'] as const;
const openTypeOptions = ['TREND', 'RANGE', 'REVERSAL', 'BREAKOUT'] as const;
const facetLabel: Record<string, string> = {
  STRONG: '强信号K', AVERAGE: '一般', WEAK: '弱信号K',
  STOP: '突破单 Stop', LIMIT: '限价单 Limit', MARKET: '市价单 Market',
  TREND: '趋势开盘', RANGE: '区间开盘', REVERSAL: '开盘反转', BREAKOUT: '开盘突破',
};

function blankDraft(base: Partial<Draft>): Draft {
  const zone = base.zone ?? 'America/New_York';
  const at = base.opened ?? nowIn(zone);
  const open = base.direction === 'SHORT' ? 'SELL' : 'BUY';
  return {
    workbookId: '', symbol: 'MES', mode: 'QUICK', direction: 'LONG', style: 'SWING', zone, opened: at, closed: '', tradingDay: '',
    qty: '1', entry: '', exit: '', stop: '', target: '', fees: '', mae: '', mfe: '', manualNet: false, manualR: false, netPnl: '', realizedR: '',
    legs: [newLeg(at, open), newLeg(at, opposite(open))], marketCycle: '', alwaysIn: '', setups: [], mistakes: [],
    adherence: 'UNRATED', grade: 'NONE', outcome: '', checklist: preEntryChecklist.map(() => false), notes: '',
    lesson: '', signalBar: '', entryOrder: '', openType: '', ...base,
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
  const gross = parseDec(t.gross_pnl), fees = parseDec(t.total_fees), net = parseDec(t.net_pnl);
  // The DTO stores the amount, not its origin. Preserve any saved amount that
  // cannot be reproduced by the recorded prices and fees.
  const manualNet = !gross || !fees || !net || cmp(sub(gross, fees), net) !== 0;
  return blankDraft({
    workbookId: t.workbook_id, symbol: t.raw_symbol || t.symbol, mode: t.executions.length > 0 ? 'EXECUTIONS' : 'QUICK', direction: t.direction,
    style: t.trade_style, zone, opened: at(t.opened_at), closed: at(t.closed_at), tradingDay: t.trading_day, qty: plain(t.total_qty), entry: plain(t.avg_entry_price),
    exit: plain(t.avg_exit_price), stop: plain(t.initial_stop_price), target: plain(t.target_price), fees: plain(t.total_fees), mae: plain(t.mae_price),
    mfe: plain(t.mfe_price), manualNet, manualR: t.is_manual_r, netPnl: plain(t.net_pnl), realizedR: t.is_manual_r ? plain(t.realized_r) : '',
    legs: t.executions.length ? t.executions.map((e) => ({ key: legSeq++, at: at(e.executed_at), originalAt: e.executed_at, action: e.action, qty: plain(e.qty), price: plain(e.price), fee: plain(e.fee), note: e.leg_note }))
      : [newLeg(at(t.opened_at), t.direction === 'LONG' ? 'BUY' : 'SELL'), newLeg(at(t.closed_at), t.direction === 'LONG' ? 'SELL' : 'BUY')],
    marketCycle: t.market_cycle, alwaysIn: t.always_in, setups: t.setup_tags, mistakes: t.mistake_tags, adherence: t.plan_adherence, grade: t.grade,
    outcome: t.close_outcome, checklist, notes,
    lesson: t.lesson_summary_md, signalBar: t.signal_bar_quality, entryOrder: t.entry_order_type, openType: t.open_type,
  });
}

function initialDraft(editing: TradeDetail | null, seed: EntrySeed | null, fallbackBook: string, openBooks: readonly Workbook[], preferShell: boolean): Draft {
  if (editing) return draftFromTrade(editing, 'America/New_York');
  if (seed) {
    return blankDraft({ workbookId: seed.workbookId, symbol: seed.symbol, direction: seed.direction, style: seed.style, mode: seed.mode, zone: seed.zone,
      opened: seed.at, marketCycle: seed.marketCycle, alwaysIn: seed.alwaysIn,
      ...(seed.entry ? { entry: seed.entry } : {}), ...(seed.stop ? { stop: seed.stop } : {}), ...(seed.target ? { target: seed.target } : {}),
      ...(seed.entryOrder ? { entryOrder: seed.entryOrder } : {}), ...(seed.notes ? { notes: seed.notes } : {}) });
  }
  const memory = readEntryMemory();
  const rememberedBook = memory.workbookId && openBooks.some((w) => w.id === memory.workbookId) ? memory.workbookId : null;
  return blankDraft({
    workbookId: (preferShell ? fallbackBook : rememberedBook ?? fallbackBook),
    ...(memory.symbol ? { symbol: memory.symbol } : {}), ...(memory.zone ? { zone: memory.zone } : {}), ...(memory.mode ? { mode: memory.mode } : {}),
  });
}

interface Props {
  instruments: Instrument[]; workbooks: Workbook[]; defaultWorkbookId: string | null; zen: boolean; redLines: RedLines | null;
  editing: TradeDetail | null; seed: EntrySeed | null; onDoneEditing: () => void; onSaved: (result: TradeSaveResult, edited: boolean) => void;
}

export function ManualEntry({ instruments, workbooks, defaultWorkbookId, zen, redLines, editing, seed, onDoneEditing, onSaved }: Props) {
  const openBooks = workbooks.filter((w) => !w.is_archived);
  const fallbackBook = defaultWorkbookId ?? openBooks.find((w) => w.kind === 'LIVE')?.id ?? openBooks[0]?.id ?? '';
  const [draft, setDraft] = useState<Draft>(() => initialDraft(editing, seed, fallbackBook, openBooks, Boolean(defaultWorkbookId)));
  const [customSetup, setCustomSetup] = useState('');
  const playbookTags = usePlaybookTags();
  const [notesView, setNotesView] = useState<'write' | 'preview'>('write');
  const [lessonOpen, setLessonOpen] = useState(() => Boolean(draft.lesson || draft.signalBar || draft.entryOrder || draft.openType));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recent] = useState(readRecentSymbols);
  const gallery = useAttachmentGallery(editing?.attachments ?? []);
  const lifetime = useEditorLifetime();
  const privateEdit = Boolean(editing && zen);

  useEffect(() => {
    if (editing || !fallbackBook) return;
    if (!draft.workbookId || (openBooks.length > 0 && !openBooks.some((w) => w.id === draft.workbookId))) setDraft((d) => ({ ...d, workbookId: fallbackBook }));
  }, [fallbackBook, draft.workbookId, editing, openBooks]);

  // Privacy boundary on new-trade form: turning zen_mode on clears plaintext prices, PnL, and free-text notes.
  useEffect(() => {
    if (!zen || editing) return;
    setDraft((d) => ({
      ...d,
      entry: '', exit: '', stop: '', target: '', fees: '', mae: '', mfe: '', netPnl: '', realizedR: '',
      notes: '', lesson: '',
      legs: d.legs.map((l) => ({ ...l, price: '', fee: '', note: '' })),
    }));
  }, [zen, editing]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const currentInstrument = useMemo(() => resolveInstrument(draft.symbol, instruments), [draft.symbol, instruments]);
  const inst = currentInstrument && editing?.symbol === currentInstrument.symbol
    ? { ...currentInstrument, multiplier: editing.multiplier_snapshot } : currentInstrument;
  const toISO = (local: string) => (local ? zonedToISO(local, draft.zone) : null);
  const keepTimestamp = (local: string, original: string | null | undefined, edited?: boolean) =>
    original && !edited && !draft.zoneEdited ? original
      : original && (local.length === 16 ? `${local}:00` : local) === isoToZoned(original, draft.zone) ? original : toISO(local);
  const legTime = (leg: LegDraft) => keepTimestamp(leg.at, leg.originalAt, leg.atEdited);
  const preview: Preview = draft.mode === 'QUICK'
    ? quickPreview({ inst, dir: draft.direction, qty: draft.qty, entry: draft.entry, exit: draft.exit, stop: draft.stop, target: draft.target,
      fees: draft.fees, netPnl: draft.manualNet ? draft.netPnl : null, manualR: draft.manualR ? draft.realizedR : '' })
    : legsPreview(draft.legs, inst, draft.stop, draft.target, legTime);
  const hasManualR = draft.manualR && Boolean(draft.realizedR.trim());
  if (draft.mode === 'EXECUTIONS' && hasManualR) preview.realizedR = draft.realizedR.trim();
  const firstLegAt = draft.mode === 'EXECUTIONS' ? draft.legs.map(legTime).filter((v): v is string => v !== null).sort()[0] ?? null : toISO(draft.opened);
  const autoDay = tradingDayOf(firstLegAt, inst?.asset_class === 'FUTURES');
  const qtyDec = parseDec(draft.qty);
  const autoFeeHint = !draft.fees && inst && qtyDec && parseDec(draft.entry) && parseDec(draft.exit)
    ? `自动 ${toPlain(qtyDec, 4)} 手 × 2 边 × ${fmtMoney(inst.default_fee_per_unit, zen, false)}` : undefined;
  const rulerPrices = {
    entry: draft.mode === 'QUICK' ? draft.entry : preview.avgEntry, exit: draft.mode === 'QUICK' ? draft.exit : preview.avgExit,
    stop: draft.stop, target: draft.target, mae: draft.mae, mfe: draft.mfe,
  };
  const rulerHasStopIssue = priceRulerIssues(preview.direction, rulerPrices).some((i) => i.key === 'stop');
  // QUICK trades are always closed by the backend; legs are closed once the position is flat.
  const positionOpen = draft.mode === 'EXECUTIONS' && (!preview.direction || legBalance(preview).canFlatten);
  const symbolChips = useMemo(() => [...new Set([...recent, ...FAVORITE_SYMBOLS])]
    .filter((s) => resolveInstrument(s, instruments)).slice(0, 10), [recent, instruments]);

  function toggle(key: 'setups' | 'mistakes', tag: string) {
    setDraft((d) => ({ ...d, [key]: d[key].includes(tag) ? d[key].filter((t) => t !== tag) : [...d[key], tag] }));
  }
  function updateLeg(key: number, patch: Partial<LegDraft>) {
    setDraft((d) => ({ ...d, legs: d.legs.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
  }
  const lastAt = (d: Draft) => (d.legs.at(-1)?.at ? shiftWall(d.legs.at(-1)?.at ?? '', 1) : nowIn(d.zone));
  function addLegAction(same: boolean) {
    const open = preview.direction === 'SHORT' ? 'SELL' : 'BUY';
    setDraft((d) => ({ ...d, legs: [...d.legs, newLeg(lastAt(d), same ? open : opposite(open))] }));
  }
  function flatten() {
    const { remaining, closing, canFlatten } = legBalance(preview);
    if (!canFlatten || !remaining || !closing) return;
    const qty = toPlain(remaining, 8);
    setDraft((d) => {
      const last = d.legs.at(-1);
      // Fill a trailing blank closing leg instead of stacking another empty row.
      if (last && !last.price.trim() && last.action === closing) return { ...d, legs: d.legs.map((l) => (l.key === last.key ? { ...l, qty } : l)) };
      return { ...d, legs: [...d.legs, newLeg(lastAt(d), closing, qty)] };
    });
  }
  function chainLeg(key: number) {
    setDraft((d) => {
      const index = d.legs.findIndex((l) => l.key === key);
      const prev = d.legs[index - 1];
      if (index <= 0 || !prev?.at) return d;
      return { ...d, legs: d.legs.map((l) => (l.key === key ? { ...l, at: shiftWall(prev.at, 1), atEdited: true } : l)) };
    });
  }
  const setOpenedAgo = (minutes: number) => setDraft((d) => ({ ...d, opened: shiftWall(nowIn(d.zone), -minutes), openedEdited: true }));

  function buildInput(): { input: TradeInput | null; problems: string[] } {
    const problems: string[] = [];
    if (!draft.workbookId) problems.push('请选择工作表。');
    if (!inst) problems.push(`未识别品种「${draft.symbol}」，请在设置中添加或检查拼写。`);
    const galleryIssue = galleryProblem(gallery);
    if (galleryIssue) problems.push(galleryIssue);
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
    // An open position never carries a close outcome; on edit always send so reverting to open clears it.
    const outcome: CloseOutcome = positionOpen ? '' : draft.outcome;
    if (editing || outcome) input.close_outcome = outcome;
    const checked = preEntryChecklist.map((item, i) => `- [${draft.checklist[i] ? 'x' : ' '}] ${item}`).join('\n');
    input.notes_md = `${draft.notes.trim()}${draft.checklist.some(Boolean) ? `\n\n${checklistMarker}\n**入场前自检**\n${checked}` : ''}`.trim();
    // Review meta: on edit always send ("" clears), plus the revision guard and the untouched ref flag.
    const meta = { lesson_summary_md: draft.lesson.trim(), signal_bar_quality: draft.signalBar, entry_order_type: draft.entryOrder, open_type: draft.openType };
    for (const [key, value] of Object.entries(meta) as [keyof typeof meta, string][]) {
      if (editing || value) input[key] = value;
    }
    if (editing) { input.expected_revision = editing.revision; input.ref_aligned = editing.ref_aligned; }
    // The ordered gallery is the single source; the backend derives the cover from its first image.
    input.attachments = gallery.toInputs();
    if (hasManualR) {
      if (parseDec(draft.realizedR)) { input.realized_r = draft.realizedR.trim(); input.is_manual_r = true; }
      else problems.push('手填 R 不是有效数字。');
    }
    if (draft.mode === 'QUICK') {
      const opened = keepTimestamp(draft.opened, editing?.opened_at, draft.openedEdited);
      if (opened) input.opened_at = opened; else problems.push('请填写开仓时间。');
      const closed = keepTimestamp(draft.closed, editing?.closed_at, draft.closedEdited);
      if (closed) { if (opened && Date.parse(closed) < Date.parse(opened)) problems.push('平仓时间早于开仓时间。'); input.closed_at = closed; }
      input.direction = draft.direction;
      for (const [key, raw, label] of [['total_qty', draft.qty, '手数'], ['avg_entry_price', draft.entry, '入场价'], ['avg_exit_price', draft.exit, '出场价']] as const) {
        if (!raw.trim()) continue;
        if (parseDec(raw)) input[key] = raw.trim(); else problems.push(`${label}不是有效数字。`);
      }
      if (draft.fees.trim()) {
        const fee = parseDec(draft.fees);
        if (!fee || fee.v < 0n) problems.push('手续费必须是非负数字。');
        else input.total_fees = draft.fees.trim();
      }
      if (draft.manualNet) {
        if (parseDec(draft.netPnl)) input.net_pnl = draft.netPnl.trim();
        else problems.push('请填写有效的净盈亏。');
      } else if (!(input.avg_entry_price && input.avg_exit_price && input.total_qty)) {
        problems.push('自动核算需填写手数、入场价与出场价；也可以切换到「手填净盈亏」。');
      }
    } else {
      const legs = draft.legs.filter((l) => l.qty.trim() || l.price.trim());
      if (legs.length === 0) problems.push('请至少添加一条成交明细。');
      input.execution_legs = legs.map((l, i) => {
        const at = legTime(l);
        if (!at || !parseDec(l.qty) || !parseDec(l.price)) problems.push(`第 ${i + 1} 条成交缺少时间、手数或价格。`);
        if (l.fee.trim() && !parseDec(l.fee)) problems.push(`第 ${i + 1} 条成交手续费无效。`);
        return { executed_at: at ?? '', action: l.action, qty: l.qty.trim(), price: l.price.trim(), ...(l.fee.trim() ? { fee: l.fee.trim() } : {}), ...(l.note.trim() ? { leg_note: l.note.trim() } : {}) };
      });
    }
    return { input: problems.length ? null : input, problems };
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const signal = lifetime.current;
    if (saving || privateEdit || !signal || signal.aborted) return;
    const { input, problems } = buildInput();
    if (!input) { setError(problems.join(' ')); return; }
    setSaving(true);
    setError(null);
    try {
      const result = editing ? await api.updateTrade(editing.id, input) : await api.createTrade(input);
      if (signal.aborted) return;
      if (!editing) rememberEntry({ workbookId: draft.workbookId, symbol: draft.symbol.trim().toUpperCase(), zone: draft.zone, mode: draft.mode }, result.trades.map((t) => t.symbol));
      onSaved(result, Boolean(editing));
      if (editing) { onDoneEditing(); return; }
      setDraft((d) => blankDraft({ workbookId: d.workbookId, symbol: d.symbol, zone: d.zone, style: d.style, mode: d.mode, direction: d.direction }));
      gallery.reset([]);
    } catch (e) {
      if (!signal.aborted) setError(errorText(e));
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  const onPaste = (event: ClipboardEvent) => {
    const { files, rejected } = imagesFromClipboard(event);
    if (files.length === 0 && rejected === 0) return;
    event.preventDefault();
    gallery.addFiles(files);
    if (rejected) setError(`已跳过 ${rejected} 个不支持的图片：只接受 PNG / JPEG / WebP。`);
  };

  const editBanner = editing && <div className="ix-notice ix-edit-banner">
    正在编辑 {editing.symbol} · {editing.trading_day} 的交易（ID {editing.id.slice(0, 10)}…）
    <button type="button" className="ix-btn ix-btn-sm" disabled={saving} onClick={onDoneEditing}>放弃编辑</button>
  </div>;
  if (privateEdit) return <div className="ix-entry">{editBanner}<PrivacyEditNotice className="ix-notice" /></div>;

  return (
    <form className="ix-entry" onSubmit={submit} onPaste={onPaste} noValidate
      onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void submit(); } }}>
      {editBanner}

      <div className="ix-instrument-strip">
        <div className="ix-symbol-chips" role="group" aria-label="常用品种">
          <span className="ix-filter-label">常用品种</span>
          {symbolChips.map((s) => <button key={s} type="button" className="ix-chip" aria-pressed={draft.symbol.toUpperCase() === s}
            onClick={() => set('symbol', s)}>{s}{recent.includes(s) && <small className="ix-chip-note">最近</small>}</button>)}
        </div>
        <InstrumentBar inst={inst} symbol={draft.symbol} zen={zen} />
      </div>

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
                  {editing && !openBooks.some((w) => w.id === draft.workbookId) && <option value={draft.workbookId}>{workbooks.find((w) => w.id === draft.workbookId)?.name ?? draft.workbookId}（已归档）</option>}
                  {openBooks.map((w) => <option key={w.id} value={w.id}>{w.name} · {w.kind}</option>)}
                </select></label>
              <label className="ix-field"><span>品种 <em>可含合约月份，如 MESZ6</em></span>
                <input className="ix-input" list="ix-instruments" value={draft.symbol} autoComplete="off" spellCheck={false} required
                  onChange={(e) => set('symbol', e.target.value.toUpperCase())} />
                <datalist id="ix-instruments">{instruments.filter((i) => i.is_active).map((i) => <option key={i.symbol} value={i.symbol}>{i.name}</option>)}</datalist></label>
              {draft.mode === 'QUICK' && <div className="ix-field"><span>方向</span>
                <Segmented<Direction> label="方向" value={draft.direction} onChange={(v) => set('direction', v)} options={[
                  { value: 'LONG', label: <><ArrowUpRight size={13} aria-hidden="true" />做多</>, tone: 'positive' },
                  { value: 'SHORT', label: <><ArrowDownRight size={13} aria-hidden="true" />做空</>, tone: 'negative' }]} /></div>}
              <div className="ix-field"><span>交易风格</span>
                <Segmented<TradeStyle> label="交易风格" value={draft.style} onChange={(v) => set('style', v)} options={[
                  { value: 'SWING', label: 'SWING 波段' }, { value: 'SCALP', label: 'SCALP 剥头皮' }]} /></div>
              <label className="ix-field"><span>时间时区</span>
                <select className="ix-select" value={draft.zone} onChange={(e) => setDraft((d) => ({ ...d, zone: e.target.value, zoneEdited: true }))}>
                  {timeZones.map((z) => <option key={z.value} value={z.value}>{z.label}</option>)}
                </select></label>
              {draft.mode === 'QUICK' && <>
                <div className="ix-field">
                  <label className="ix-field"><span>开仓时间</span>
                    <input className="ix-input" type="datetime-local" step="1" value={draft.opened} onChange={(e) => setDraft((d) => ({ ...d, opened: e.target.value, openedEdited: true }))} required /></label>
                  <span className="ix-quick-times" role="group" aria-label="开仓时间快捷">
                    <button type="button" className="ix-btn ix-btn-ghost ix-btn-xs" onClick={() => setOpenedAgo(0)}>现在</button>
                    <button type="button" className="ix-btn ix-btn-ghost ix-btn-xs" onClick={() => setOpenedAgo(5)}>−5m</button>
                    <button type="button" className="ix-btn ix-btn-ghost ix-btn-xs" onClick={() => setOpenedAgo(15)}>−15m</button>
                  </span>
                </div>
                <label className="ix-field"><span>平仓时间 <em>留空 = 同开仓</em></span>
                  <input className="ix-input" type="datetime-local" step="1" value={draft.closed} min={draft.opened} onChange={(e) => setDraft((d) => ({ ...d, closed: e.target.value, closedEdited: true }))} /></label>
              </>}
              <label className="ix-field"><span>交易日 <em>{autoDay ? `自动：${autoDay}` : '按开仓时间自动计算'}</em></span>
                <input className="ix-input" type="date" name="trading_day" value={draft.tradingDay} onChange={(e) => set('tradingDay', e.target.value)} aria-describedby="ix-day-hint" />
                <small id="ix-day-hint" className="ix-hint">期货 18:00 ET 之后开仓计入下一交易日；清空后按开仓时间自动计算。</small></label>
            </div>
          </section>

          {draft.mode === 'EXECUTIONS' && <LegsEditor legs={draft.legs} inst={inst} zen={zen} preview={preview} onChange={updateLeg}
            onAdd={() => setDraft((d) => ({ ...d, legs: [...d.legs, newLeg(lastAt(d), d.legs.at(-1)?.action ?? 'BUY')] }))}
            onAddAction={addLegAction} onFlatten={flatten} onChain={chainLeg}
            onRemove={(key) => setDraft((d) => ({ ...d, legs: d.legs.filter((l) => l.key !== key) }))} />}

          <section className="ix-card" aria-labelledby="ix-risk">
            <div className="ix-card-head">
              <h2 id="ix-risk" aria-label="价格、风险与盈亏比 (R)">价格、风险与盈亏比 (R) <InfoTip content="净盈亏与实际 R 可以独立手填；没有手填 R 时按初始止损计算。" label="风险与 R 计算说明" /></h2>
              <div>
                {draft.mode === 'QUICK' && <label className="ix-switch"><input type="checkbox" checked={draft.manualNet} onChange={(e) => set('manualNet', e.target.checked)} />
                  <span>手填净盈亏</span></label>}
                <label className="ix-switch"><input type="checkbox" checked={draft.manualR} onChange={(e) => set('manualR', e.target.checked)} />
                  <span>手填实际 R</span></label>
              </div>
            </div>
            <div className="ix-form-grid ix-form-grid-4">
              {draft.mode === 'QUICK' && <>
                <NumField label="手数" value={draft.qty} onChange={(v) => set('qty', v)} />
                <NumField label="入场均价" value={draft.entry} onChange={(v) => set('entry', v)} />
                <NumField label="出场均价" value={draft.exit} onChange={(v) => set('exit', v)} />
                <NumField label="手续费合计 $" hint={autoFeeHint} value={draft.fees} placeholder={zen ? '' : preview.fees ?? ''} onChange={(v) => set('fees', v)} />
              </>}
              <NumField label="初始止损价" hint="用于计算 1R" value={draft.stop} onChange={(v) => set('stop', v)} />
              <NumField label="目标价" hint="计划盈亏比" value={draft.target} onChange={(v) => set('target', v)} />
              <NumField label="最大浮亏价 MAE" value={draft.mae} onChange={(v) => set('mae', v)} />
              <NumField label="最大浮盈价 MFE" value={draft.mfe} onChange={(v) => set('mfe', v)} />
              {draft.mode === 'QUICK' && draft.manualNet && <NumField label="净盈亏 $（扣费后）" value={draft.netPnl} onChange={(v) => set('netPnl', v)} />}
              {draft.manualR && <NumField label="Realized R" hint="留空 = 按止损计算" value={draft.realizedR} onChange={(v) => set('realizedR', v)} />}
            </div>
            <div className="ix-ruler-block">
              <PriceRuler direction={preview.direction} prices={rulerPrices} zen={zen} r={{ target: preview.plannedR, exit: preview.realizedR }} />
            </div>
            <RiskGuard preview={preview} redLines={redLines} zen={zen} manualR={hasManualR} />
            <PreviewStrip preview={preview} zen={zen} manual={hasManualR} hideStopWarning={rulerHasStopIssue} />
          </section>
        </div>

        <aside className="ix-entry-col" aria-label="复盘属性">
          <section className="ix-card" aria-labelledby="ix-review">
            <div className="ix-card-head"><h2 id="ix-review">复盘属性</h2></div>
            <ChipGroup label="市场周期 (Al Brooks)" options={marketCycles} selected={draft.marketCycle ? [draft.marketCycle] : []}
              onToggle={(v) => set('marketCycle', draft.marketCycle === v ? '' : v)} />
            <ChipGroup label="Always-In 方向" options={alwaysInOptions} selected={draft.alwaysIn ? [draft.alwaysIn] : []}
              onToggle={(v) => set('alwaysIn', draft.alwaysIn === v ? '' : v)} />
            <ChipGroup label="Setup（可多选）" options={mergeTagOptions(commonSetups, playbookTags.setups, draft.setups)} selected={draft.setups} onToggle={(v) => toggle('setups', v)}>
              <div className="ix-inline-add">
                <input className="ix-input" placeholder="自定义 Setup，回车添加" value={customSetup} onChange={(e) => setCustomSetup(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const v = customSetup.trim(); if (v && !draft.setups.includes(v)) toggle('setups', v); setCustomSetup(''); } }} />
                <button type="button" className="ix-btn ix-btn-sm" aria-label="添加自定义 Setup"
                  onClick={() => { const v = customSetup.trim(); if (v && !draft.setups.includes(v)) toggle('setups', v); setCustomSetup(''); }}><Plus size={14} aria-hidden="true" /></button>
              </div>
            </ChipGroup>
            <ChipGroup label="常见错误标签" options={mergeTagOptions(commonMistakes, playbookTags.mistakes, draft.mistakes)} selected={draft.mistakes} onToggle={(v) => toggle('mistakes', v)} danger
              render={(v) => <>{v}{mistakeHint[v] && <small>{mistakeHint[v]}</small>}</>} />
            <div className="ix-field"><span>计划遵守度</span>
              <Segmented<PlanAdherence> label="计划遵守度" size="sm" value={draft.adherence} onChange={(v) => set('adherence', v)} options={[
                { value: 'ON_PLAN', label: '按计划' }, { value: 'PARTIAL', label: '部分' }, { value: 'OFF_PLAN', label: '没按计划' }, { value: 'UNRATED', label: '免评' }]} /></div>
            <div className="ix-field"><span>单笔评级</span>
              <Segmented<Grade> label="单笔评级" value={draft.grade} onChange={(v) => set('grade', v)} options={[
                { value: 'A', label: 'A' }, { value: 'B', label: 'B' }, { value: 'C', label: 'C' }, { value: 'F', label: 'F 违纪' }, { value: 'NONE', label: '未评' }]} /></div>
            <div className="ix-field"><span>平仓结果 <em>决定胜率归类；推保不计入胜率分母</em></span>
              <CloseOutcomeSelect value={positionOpen ? '' : draft.outcome} onChange={(v) => set('outcome', v)} disabled={positionOpen}
                disabledHint="平仓后可选" data-testid="entry-close-outcome" /></div>
            <fieldset className="ix-checklist">
              <legend>入场前纪律自检 <em>{draft.checklist.filter(Boolean).length}/{preEntryChecklist.length}</em></legend>
              {preEntryChecklist.map((item, i) => <label key={item} className="ix-check">
                <input type="checkbox" checked={draft.checklist[i] ?? false} onChange={(e) => set('checklist', draft.checklist.map((v, j) => (j === i ? e.target.checked : v)))} /><span>{item}</span></label>)}
            </fieldset>
          </section>

          <section className="ix-card" aria-labelledby="ix-media">
            <div className="ix-card-head">
              <h2 id="ix-media" aria-label="多图胶片与笔记"><Images size={17} aria-hidden="true" />多图胶片与笔记 <InfoTip content="按阶段归类 HTF / 5M / 1M / 入场 / 离场 / 批注，图越多复盘越完整。" label="胶片与笔记说明" /></h2>
            </div>
            <AttachmentGalleryEditor gallery={gallery} capturePagePaste />
            <div className="ix-notes">
              <div className="ix-notes-head">
                <Segmented<'write' | 'preview'> label="笔记视图" size="sm" value={notesView} onChange={setNotesView}
                  options={[{ value: 'write', label: '编写' }, { value: 'preview', label: '预览' }]} />
              </div>
              {notesView === 'write'
                ? <label className="ix-field"><span>交易心得 <em>Markdown · 当时怎么想、怎么做</em></span>
                  <textarea className="ix-textarea" value={draft.notes} onChange={(e) => set('notes', e.target.value)} placeholder="信号 K、入场理由、管理过程、离场原因…" /></label>
                : <div className="ix-field"><span>心得预览</span><div className="ix-md">{draft.notes.trim() ? <Markdown source={draft.notes} /> : <p className="ix-quiet">还没有笔记。</p>}</div></div>}
            </div>
            <details className="ix-lesson-fold" open={lessonOpen} onToggle={(e) => setLessonOpen(e.currentTarget.open)}>
              <summary>经验总结与执行细节 <em>可选 · 复盘日志双卡与 AI 诊断会引用</em>
                {(draft.lesson || draft.signalBar || draft.entryOrder || draft.openType) && <span className="ix-tag">已填</span>}</summary>
              <div className="ix-lesson-body">
                <label className="ix-field"><span>经验总结 <em>下次遇到同样情形的规矩</em></span>
                  <textarea className="ix-textarea" value={draft.lesson} onChange={(e) => set('lesson', e.target.value)}
                    placeholder="例如：开盘第一根强趋势 K 后不逆势挂限价；等第二入场再动手。" /></label>
                <ChipGroup label="信号K质量" options={[...new Set([...signalBarOptions, ...(draft.signalBar ? [draft.signalBar] : [])])]} selected={draft.signalBar ? [draft.signalBar] : []}
                  onToggle={(v) => set('signalBar', draft.signalBar === v ? '' : v)} render={(v) => facetLabel[v] ?? v} />
                <ChipGroup label="入场方式" options={[...new Set([...entryOrderOptions, ...(draft.entryOrder ? [draft.entryOrder] : [])])]} selected={draft.entryOrder ? [draft.entryOrder] : []}
                  onToggle={(v) => set('entryOrder', draft.entryOrder === v ? '' : v)} render={(v) => facetLabel[v] ?? v} />
                <ChipGroup label="开盘判断" options={[...new Set([...openTypeOptions, ...(draft.openType ? [draft.openType] : [])])]} selected={draft.openType ? [draft.openType] : []}
                  onToggle={(v) => set('openType', draft.openType === v ? '' : v)} render={(v) => facetLabel[v] ?? v} />
              </div>
            </details>
          </section>
        </aside>
      </div>

      <div className="ix-submitbar">
        <div className="ix-submit-summary" aria-live="polite">
          {preview.direction && <DirectionBadge direction={preview.direction} />}
          <span>净盈亏 <b className={toneClass(preview.net)}>{fmtMoney(preview.net, zen)}</b></span>
          <span>Realized <b className={toneClass(preview.realizedR)}>{fmtR(preview.realizedR)}</b></span>
          <span className="ix-submit-imgs"><Images size={13} aria-hidden="true" />{gallery.items.length} 张图{gallery.pending > 0 && <small> · 上传中 {gallery.pending}</small>}</span>
          <span className="ix-quiet">Ctrl+Enter 保存</span>
        </div>
        {error && <ErrorBanner message={error} />}
        <button type="submit" className="ix-btn ix-btn-primary" disabled={saving}>
          {saving ? <Loader2 size={15} className="ix-spin" aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}{editing ? '保存修改' : '保存交易'}</button>
      </div>
    </form>
  );
}

function InstrumentBar({ inst, symbol, zen }: { inst: Instrument | null; symbol: string; zen: boolean }) {
  if (!inst) return <div className="ix-instbar is-unknown" role="status">未识别品种 <b>{symbol || '—'}</b>：请在「设置与数据中心 → 品种表」添加，或检查拼写。</div>;
  const tickValue = (() => { const t = parseDec(inst.tick_size), m = parseDec(inst.multiplier); return t && m ? toPlain({ v: t.v * m.v, s: t.s + m.s }, 4) : null; })();
  return (
    <dl className="ix-instbar" aria-label="品种参数">
      <div><dt>品种</dt><dd><b>{inst.symbol}</b> {inst.name}{symbol.toUpperCase() !== inst.symbol && <span className="ix-tag">合约 {symbol.toUpperCase()}</span>}</dd></div>
      <div><dt>类别</dt><dd>{inst.asset_class}</dd></div>
      <div><dt>合约乘数</dt><dd>× {fmtQty(inst.multiplier)}</dd></div>
      <div><dt>Tick Size</dt><dd>{fmtPrice(inst.tick_size)}{tickValue && <small> = {fmtMoney(tickValue, zen, false)}/tick</small>}</dd></div>
      <div><dt>默认手续费</dt><dd>{fmtMoney(inst.default_fee_per_unit, zen, false)} /手/边</dd></div>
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
    <fieldset className="ix-field">
      <legend>{label}</legend>
      <div className={`ix-chips${danger ? ' ix-chips-danger' : ''}`}>
        {options.map((o) => <button key={o} type="button" className="ix-chip" aria-pressed={selected.includes(o)} onClick={() => onToggle(o)}>{render ? render(o) : o}</button>)}
      </div>
      {children}
    </fieldset>
  );
}

function PreviewStrip({ preview, zen, manual, hideStopWarning }: { preview: Preview; zen: boolean; manual: boolean; hideStopWarning: boolean }) {
  const warnings = hideStopWarning ? preview.warnings.filter((w) => !w.startsWith('止损价位于首仓入场价')) : preview.warnings;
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
      {warnings.map((w) => <p key={w} className="ix-notice">{w}</p>)}
      {!manual && !preview.risk1R && <p className="ix-hint">未填初始止损时 Realized R 为空，统计里会计入「缺 R 单」。</p>}
    </div>
  );
}
