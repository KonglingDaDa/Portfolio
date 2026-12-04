import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCheck, CornerUpLeft, Loader2, MessageCircleQuestion, PenLine, Save, Sparkles, Trophy, Undo2, X } from 'lucide-react';
import { api, attachmentURL } from '../../contracts/api';
import { KlineReplayCard } from '../../components/charts/KlineReplayCard';
import { draftRows, isConflict, patchReview } from '../../components/trade/review';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import type {
  DailyReview, DailyReviewInput, DiagnoseDayResponse, DiagnoseSection, Grade, ReferenceReview, TradeAIDraft, TradeDetail, TradeReviewPatch, Unit, Workbook,
} from '../../contracts/types';
import { AIField, ReadEditText } from './aiDraft';
import type { AIBinding } from './aiDraft';
import { AILiveStreamWindow } from './AILiveStreamWindow';
import { DAY_CHAT_ANCHOR, DayFreeChatCard } from './DayFreeChatCard';
import {
  acceptAll, acceptKey, applySuggestion, canFill, deriveSuggestions, discardKey, draftState, mergeAI, pendingKeys, pruneProvenance,
  sectionOfKey,
} from './aiMerge';
import {
  cancelDiagnosis, consumeNotice, dayKey, DIAGNOSE_SECTIONS, editDraft, getDismissed, getDraft, getEntry, inputOf, mountDay, priorDependencies,
  putDraft, releaseDraft, sameInput as same, SECTION_LABEL, setAIPending, setBaseline, setDismissed, setUndo, startDiagnosis, tradeDraftId,
  unmountDay, updateDraft as updateStoredDraft, useAIPendingDays, useDiagnosingDays, useDiagnosisEntry, useDraft,
} from './diagnosisStore';
import type { AIRun, DayNotice, PriorDependency, SectionStatus } from './diagnosisStore';
import { dayTitle, etClock, money, numText, pctText, rText, subtractDecimals, toneClass } from './format';
import { attachmentItems, draftsOf } from './JournalGallery';
import type { GalleryItem } from './JournalGallery';
import { describeError, GRADES, isAbort, RED_LINE_META, SECTIONS } from './labels';
import type { SectionID } from './labels';
import { ReferenceCharts, TradeTimeline } from './KeyTrades';
import { PriorDayDependencyDialog } from './PriorDayDependencyDialog';
import { BehaviorSection, ExecutionSection, OverviewSection, PnLSequence, ReviewSection, ScratchpadSection } from './Sections';
import { TradeDrawer } from './TradeDrawer';
import { GradeSeal, KindBadge, Notice } from './ui';
import { findTradeDay, shiftWeekday, WeekStrip } from './WeekStrip';

interface Props {
  workbook: Workbook;
  date: string;
  onPickDate: (day: string) => void;
  zen: boolean;
  unit: Unit;
  onZoom: (src: string, title: string) => void;
  onGallery: (items: GalleryItem[], index: number) => void;
  /** Deep-linked trade (`?trade=<id>`) to scroll to and expand once the day has loaded. */
  focusTradeId: string | null;
  /** `&drawer=1`: also open that trade's review drawer. */
  openDrawer: boolean;
}

const NO_OUTPUTS: readonly DiagnoseDayResponse[] = [];

function reducedMotion() { return matchMedia('(prefers-reduced-motion: reduce)').matches; }

/** Typing, an open dialog, or a modifier key must never be hijacked by the day-switch shortcuts. */
function shortcutBlocked(event: KeyboardEvent) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return true;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], dialog')) return true;
  return document.querySelector('dialog[open]') !== null;
}

/** One left/right-pageable set: My Review, External Review, then every trade's screenshots in entry order. */
function dayGalleryOf(date: string, reference: ReferenceReview, trades: TradeDetail[]) {
  const items: GalleryItem[] = [];
  if (reference.my_chart_attachment_id) items.push({ key: 'my', src: attachmentURL(reference.my_chart_attachment_id), title: `${date} · My Review`, badge: 'MY REVIEW' });
  if (reference.ref_chart_attachment_id) {
    items.push({ key: 'ref', src: attachmentURL(reference.ref_chart_attachment_id), title: `${date} · ${reference.ref_source_title || 'External Review'}`, badge: 'EXTERNAL' });
  }
  [...trades].sort((a, b) => a.opened_at.localeCompare(b.opened_at)).forEach((trade, order) => {
    items.push(...attachmentItems(draftsOf(trade.attachments), (position) => `第 ${order + 1} 笔 · ${trade.symbol} ${etClock(trade.opened_at)} · 第 ${position + 1} 张`, `${trade.id}:`));
  });
  return items;
}

/**
 * Keyboard day switching for the day review: [ / ] previous / next weekday, Shift+[ / Shift+] ({ / })
 * the nearest day with trades. Also backs the week strip's quick-jump buttons.
 */
function useDayNavigation(workbookId: string, date: string, onPickDate: (day: string) => void, onNotice: (notice: DayNotice) => void) {
  const lifetime = useEditorLifetime();
  const [jumping, setJumping] = useState(false);
  const busy = useRef(false);

  const jumpToTradeDay = useCallback(async (direction: -1 | 1) => {
    const signal = lifetime.current;
    if (busy.current || !signal || signal.aborted) return;
    busy.current = true;
    setJumping(true);
    try {
      const day = await findTradeDay(workbookId, date, direction, signal);
      if (signal.aborted) return;
      if (day) onPickDate(day);
      else onNotice({ tone: 'info', text: `${direction < 0 ? '往前' : '往后'} 24 个月内没有有交易的日子。` });
    } catch (reason) {
      if (!signal.aborted && !isAbort(reason)) onNotice({ tone: 'error', text: describeError(reason, '查找有交易的日子') });
    } finally {
      busy.current = false;
      if (!signal.aborted) setJumping(false);
    }
  }, [lifetime, workbookId, date, onPickDate, onNotice]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (shortcutBlocked(event)) return;
      const step = ({ '[': -1, ']': 1, '{': -1, '}': 1 } as Record<string, -1 | 1>)[event.key];
      if (step === undefined) return;
      event.preventDefault();
      if (event.key === '{' || event.key === '}') void jumpToTradeDay(step);
      else onPickDate(shiftWeekday(date, step));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [date, onPickDate, jumpToTradeDay]);

  return { jumping, jumpToTradeDay };
}

/** Mode 2: one trading day, six chapters. */
export function DayView({ workbook, date, onPickDate, zen, unit, onZoom, onGallery, focusTradeId, openDrawer }: Props) {
  const key = dayKey(workbook.id, date);
  const lifetime = useEditorLifetime();
  const [review, setReviewState] = useState<DailyReview | null>(null);
  // The draft lives in the diagnosis store so AI chapters can land in it even while this view is unmounted.
  const ownedDraft = useDraft(key);
  const draft = review ? ownedDraft?.value ?? null : null;
  const dirty = ownedDraft?.dirty ?? false;
  const entry = useDiagnosisEntry(key);
  const aiRun = entry?.run ?? null;
  const outputs = entry?.outputs ?? NO_OUTPUTS;
  const undo = entry?.undo ?? null;
  const lastNotice = entry?.lastNotice ?? null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<DayNotice | null>(null);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const [calendarTick, setCalendarTick] = useState(0);
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [focusTrade, setFocusTrade] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [useSearch, setUseSearch] = useState(false);
  const [dismissed, setDismissedState] = useState<Set<string>>(() => getDismissed(key) ?? new Set());
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const [priorDeps, setPriorDeps] = useState<PriorDependency[] | null>(null);

  /** Every loaded review is also the store's baseline for this day's dirty flag. */
  const setReview = useCallback((next: DailyReview) => {
    setBaseline(key, next);
    setReviewState(next);
  }, [key]);

  useEffect(() => {
    mountDay(key);
    return () => { unmountDay(key); releaseDraft(key); };
  }, [key]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null); setNotice(null); setFocusTrade(null);
    // A stale undo snapshot must not resurface; keep it only while a run or its completion notice is pending.
    const known = getEntry(key);
    if (!known?.run && !known?.lastNotice) setUndo(key, null);
    api.getDailyReview(workbook.id, date, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.workbook_id !== workbook.id || result.trading_day !== date) {
        setError('读取结果不属于当前工作表和日期。');
        setLoading(false);
        return;
      }
      setReview(result);
      const value = inputOf(result);
      const cached = getDraft(key);
      if (cached?.key === key && cached.dirty && !same(cached.value, value)) {
        setNotice(result.revision === cached.baseRevision
          ? { tone: 'info', text: '已恢复本日未保存的草稿。' }
          : { tone: 'error', stale: true, text: `已恢复本日未保存的草稿，但服务端已有新版本（草稿基于第 ${cached.baseRevision} 版，最新第 ${result.revision} 版）。直接保存将触发冲突保护，不会覆盖新版本；可重载最新内容，或确认保留你的修改。` });
      } else putDraft(key, { key, dirty: false, value, baseRevision: result.revision });
      setLoading(false);
    }, (reason: unknown) => {
      if (controller.signal.aborted || isAbort(reason)) return;
      setError(describeError(reason, '读取单日复盘')); setLoading(false);
    });
    return () => controller.abort();
  }, [workbook.id, date, key, revision, setReview]);

  // A diagnosis that finished (here or in the background) reports once the day is on screen.
  const ready = review !== null;
  useEffect(() => {
    if (!ready || !lastNotice) return;
    setNotice((current) => current?.stale ? current : lastNotice);
    consumeNotice(key, lastNotice);
  }, [ready, lastNotice, key]);

  useEffect(() => { setDismissed(key, dismissed); }, [key, dismissed]);

  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);

  const runStarted = aiRun?.started ?? null;
  useEffect(() => {
    if (runStarted === null) return;
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - runStarted) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [runStarted]);

  const updateDraft = useCallback((change: (value: DailyReviewInput) => DailyReviewInput) => updateStoredDraft(key, change), [key]);

  function patch<K extends keyof DailyReviewInput>(field: K, value: DailyReviewInput[K]) {
    updateDraft((current) => ({ ...current, [field]: value }));
  }

  /**
   * Re-reads the day (03/04 aggregates after a trade PATCH) without discarding unsaved daily edits.
   * A dirty draft keeps its base revision, so it still cannot silently overwrite a newer save.
   */
  const refreshReview = useCallback(async () => {
    const signal = lifetime.current;
    if (!signal || signal.aborted) return;
    try {
      const result = await api.getDailyReview(workbook.id, date, signal);
      if (signal.aborted || result.workbook_id !== workbook.id || result.trading_day !== date) return;
      setReview(result);
      const next = inputOf(result);
      editDraft(key, (current) => {
        if (current?.key !== key) return current;
        if (!current.dirty || same(current.value, next)) return { key, value: next, dirty: false, baseRevision: result.revision };
        return { ...current, dirty: true };
      });
    } catch (reason) {
      if (!signal.aborted && !isAbort(reason)) setNotice({ tone: 'error', text: describeError(reason, '刷新本日复盘') });
    }
  }, [lifetime, workbook.id, date, key, setReview]);

  // An adopted (post-reload) server run carries latest_ai_run: re-read the day once it ends.
  const remoteRun = useRef(false);
  useEffect(() => {
    if (aiRun?.remote) { remoteRun.current = true; return; }
    if (!aiRun && remoteRun.current) { remoteRun.current = false; void refreshReview(); }
  }, [aiRun, refreshReview]);

  /**
   * Conflict resolution after a 409 or a stale restored draft. `discard` loads the latest server version;
   * `keep` re-bases the local edits on it, so the next save deliberately replaces that version.
   */
  const resolveStale = useCallback(async (mode: 'discard' | 'keep') => {
    const signal = lifetime.current;
    if (!signal || signal.aborted) return;
    if (mode === 'discard' && !window.confirm('放弃本日未保存的修改并载入服务端最新版本？')) return;
    try {
      const result = await api.getDailyReview(workbook.id, date, signal);
      if (signal.aborted || result.workbook_id !== workbook.id || result.trading_day !== date) return;
      setReview(result);
      const next = inputOf(result);
      editDraft(key, (current) => {
        if (current?.key !== key) return current;
        if (mode === 'discard' || same(current.value, next)) return { key, value: next, dirty: false, baseRevision: result.revision };
        return { key, value: current.value, dirty: true, baseRevision: result.revision };
      });
      setUndo(key, null);
      setNotice(mode === 'discard'
        ? { tone: 'info', text: `已载入第 ${result.revision} 版，本地未保存修改已放弃。` }
        : { tone: 'info', text: `已基于最新第 ${result.revision} 版保留你的修改；保存后将以你的内容为准。` });
    } catch (reason) {
      if (!signal.aborted && !isAbort(reason)) setNotice({ tone: 'error', text: describeError(reason, '载入最新版本') });
    }
  }, [lifetime, workbook.id, date, key, setReview]);

  async function save() {
    const submitted = getDraft(key);
    const signal = lifetime.current;
    if (saving || !signal || signal.aborted || submitted?.key !== key || !submitted.dirty) return;
    setSaving(true); setNotice(null);
    try {
      const body: DailyReviewInput = { ...pruneProvenance(submitted.value), expected_revision: submitted.baseRevision };
      const saved = await api.updateDailyReview(workbook.id, date, body);
      if (saved.workbook_id !== workbook.id || saved.trading_day !== date) throw new Error('保存结果不属于当前工作表和日期。');
      if (signal.aborted) {
        // A save may finish after navigation. Never delete a newer draft for that day; one edited on top
        // of the submitted draft (by hand or by a background AI chapter) now descends from the saved revision.
        const cached = getDraft(key);
        if (cached === submitted) putDraft(key, null);
        else if (cached && cached.baseRevision === submitted.baseRevision) {
          setBaseline(key, saved);
          putDraft(key, { ...cached, baseRevision: saved.revision });
        }
        return;
      }
      const next = inputOf(saved);
      setReview(saved);
      editDraft(key, (current) => {
        if (current?.key !== key) return current;
        const value = current === submitted ? next : current.value;
        return { key, value, dirty: !same(value, next), baseRevision: saved.revision };
      });
      setUndo(key, null);
      setCalendarTick((v) => v + 1);
      setNotice({ tone: 'ok', text: `${date} 复盘已保存。` });
    } catch (reason) {
      if (signal.aborted) return;
      if (isConflict(reason)) setNotice({ tone: 'error', stale: true, text: `这一天的复盘已在别处更新（版本冲突，你的草稿基于第 ${submitted.baseRevision} 版）。你的修改仍保留在页面上，没有覆盖任何内容：可重载最新内容，或确认保留你的修改后再保存。` });
      else setNotice({ tone: 'error', text: describeError(reason, '保存本日复盘') });
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  /**
   * Starts this day's run in the store: chapters run in parallel and merge as they land, independent of
   * this view's lifetime and of every other day's run. Saving stays available throughout.
   */
  function diagnose(sections: readonly DiagnoseSection[] = DIAGNOSE_SECTIONS) {
    const life = lifetime.current;
    const start = getDraft(key);
    if (getEntry(key)?.run || !life || life.aborted || !review || start?.key !== key) return;
    setNotice(null);
    startDiagnosis({ workbookId: workbook.id, day: date, sections, useSearch, undo: start.value });
  }

  /** Whole-day diagnosis: first check earlier days whose lessons are not saved yet. */
  function requestDiagnose() {
    if (getEntry(key)?.run) return;
    const dependencies = priorDependencies(workbook.id, date);
    if (dependencies.length > 0) setPriorDeps(dependencies);
    else diagnose();
  }

  const openTradeInTimeline = useCallback((id: string) => {
    setFocusTrade(null);
    requestAnimationFrame(() => setFocusTrade(id));
  }, []);

  const jumpFromReflection = useCallback((tradeId: string, anchorId: string) => {
    setReturnTo(anchorId);
    openTradeInTimeline(tradeId);
  }, [openTradeInTimeline]);

  function jumpToChat() {
    const target = document.getElementById(DAY_CHAT_ANCHOR);
    target?.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    target?.focus({ preventScroll: true });
  }

  function returnToReview() {
    const anchor = returnTo ? document.getElementById(returnTo) : null;
    const target = anchor ?? document.getElementById('jr-sec-review');
    target?.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
    target?.focus({ preventScroll: true });
    setReturnTo(null);
  }

  // Deep link: once this day's trades are known, expand and scroll to the linked trade (once).
  const consumedLink = useRef<string | null>(null);
  useEffect(() => {
    if (!review || !focusTradeId || consumedLink.current === focusTradeId) return;
    if (!review.trades.some((trade) => trade.id === focusTradeId)) return;
    consumedLink.current = focusTradeId;
    openTradeInTimeline(focusTradeId);
    if (openDrawer) setDrawerId(focusTradeId);
  }, [review, focusTradeId, openDrawer, openTradeInTimeline]);

  const { jumping, jumpToTradeDay } = useDayNavigation(workbook.id, date, onPickDate, setNotice);

  const dayGallery = useMemo(() => draft && review ? dayGalleryOf(date, draft.reference, review.trades) : [], [date, draft, review]);
  const openGalleryAt = useCallback((itemKey: string) => {
    const index = dayGallery.findIndex((item) => item.key === itemKey);
    if (index >= 0) onGallery(dayGallery, index);
  }, [dayGallery, onGallery]);

  /* ---------- AI state derived from the draft and every known diagnosis ---------- */
  const latestRun = review?.latest_ai_run ?? null;
  const allOutputs = useMemo(() => {
    const list: DiagnoseDayResponse[] = latestRun?.output ? [latestRun.output] : [];
    for (const output of outputs) if (!list.some((item) => item.run_id === output.run_id)) list.push(output);
    return list;
  }, [latestRun, outputs]);
  const suggestions = useMemo(() => (draft ? deriveSuggestions(draft, allOutputs, dismissed) : new Map()), [draft, allOutputs, dismissed]);
  const pending = useMemo(() => (draft ? pendingKeys(draft) : []), [draft]);
  const tradeDrafts = useMemo(() => {
    const map = new Map<string, TradeAIDraft>();
    for (const output of allOutputs) for (const item of output.trade_drafts ?? []) map.set(item.trade_id, item);
    for (const [id, item] of map) {
      const trade = review?.trades.find((candidate) => candidate.id === id);
      if (!trade || dismissed.has(tradeDraftId(item)) || draftRows(item, trade).length === 0) map.delete(id);
    }
    return map;
  }, [allOutputs, review, dismissed]);
  const fillable = Boolean(draft && latestRun?.output && !aiRun && canFill(draft, latestRun.output));
  const runIdForApply = allOutputs.at(-1)?.run_id ?? 'manual';

  const hasPendingAI = pending.length > 0 || tradeDrafts.size > 0;
  useEffect(() => { if (ready) setAIPending(key, hasPendingAI); }, [ready, key, hasPendingAI]);
  const storedAIDays = useAIPendingDays(workbook.id);
  const aiDays = useMemo(() => {
    if (!ready || storedAIDays.has(date) === hasPendingAI) return storedAIDays;
    const days = new Set(storedAIDays);
    if (hasPendingAI) days.add(date); else days.delete(date);
    return days;
  }, [ready, storedAIDays, date, hasPendingAI]);
  const diagnosingDays = useDiagnosingDays(workbook.id);

  const ai: AIBinding = {
    zen,
    running: aiRun !== null,
    state: (fieldKey) => (draft ? draftState(draft, fieldKey) : 'none'),
    suggestion: (fieldKey) => suggestions.get(fieldKey),
    accept: (fieldKey) => updateDraft((value) => acceptKey(value, fieldKey)),
    discard: (fieldKey) => updateDraft((value) => discardKey(value, fieldKey)),
    rewrite: (fieldKey) => diagnose([sectionOfKey(fieldKey)]),
    apply: (suggestion, mode) => updateDraft((value) => applySuggestion(value, suggestion, mode, runIdForApply)),
    dismiss: (suggestion) => setDismissedState((set) => new Set(set).add(suggestion.id)),
  };

  async function saveTradeReview(trade: TradeDetail, change: TradeReviewPatch) {
    const updated = await patchReview(trade, change);
    setReviewState((current) => current ? { ...current, trades: current.trades.map((item) => item.id === updated.id ? updated : item) } : current);
    setCalendarTick((v) => v + 1);
    void refreshReview();
  }

  return <div className="jr-day">
    <WeekStrip workbookId={workbook.id} date={date} onPick={onPickDate} onJump={(direction) => void jumpToTradeDay(direction)} jumping={jumping}
      zen={zen} unit={unit} revision={revision + calendarTick} aiDays={aiDays} diagnosingDays={diagnosingDays} />
    {loading && !review && <p className="jr-muted jr-inline"><Loader2 className="jr-spin" size={16} aria-hidden="true" />正在读取 {date} 复盘…</p>}
    {error && <Notice tone="error">{error} <button type="button" className="jr-link" onClick={() => setRevision((v) => v + 1)}>重试</button></Notice>}
    {review && draft && <>
      <DayHeader workbook={workbook} date={date} review={review} draft={draft} zen={zen} dirty={dirty} saving={saving} ai={ai}
        onGrade={(daily_grade) => patch('overview', { ...draft.overview, daily_grade })}
        onComment={(grade_comment) => patch('overview', { ...draft.overview, grade_comment })}
        onSave={() => void save()} onFocusTrade={openTradeInTimeline}
        aiControls={<>
          <AIControls run={aiRun} elapsed={elapsed} useSearch={useSearch} onUseSearch={setUseSearch} disabled={review.trades.length === 0}
            onDiagnose={requestDiagnose} onCancel={() => cancelDiagnosis(workbook.id, date)} />
          <button type="button" className="jr-btn jr-btn-ghost" data-testid="day-chat-jump" onClick={jumpToChat} title="跳到本页「AI 教练 · 自由追问」卡片">
            <MessageCircleQuestion size={15} aria-hidden="true" />追问教练
          </button>
        </>}
        liveStream={aiRun ? <AILiveStreamWindow key={key} streamKey={key} zen={zen} /> : null} />
      <AIStatusBar run={aiRun} pending={pending.length} suggestions={suggestions.size} tradeDrafts={tradeDrafts.size} latest={latestRun} fillable={fillable}
        onAcceptAll={() => updateDraft(acceptAll)}
        onFill={() => { const output = latestRun?.output; if (output) { setUndo(key, draft); updateDraft((value) => mergeAI(value, output, latestRun.id)); } }}
        onRerun={requestDiagnose} />
      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
        {notice.text}
        {undo && notice.tone !== 'error' && <> <button type="button" className="jr-link" onClick={() => { updateDraft(() => undo); setUndo(key, null); setNotice(null); }}><Undo2 size={13} aria-hidden="true" />撤销 AI 填充</button></>}
        {notice.stale && <>
          {' '}<button type="button" className="jr-link" onClick={() => void resolveStale('discard')}>重载最新内容（放弃本地修改）</button>
          {' '}<button type="button" className="jr-link" onClick={() => void resolveStale('keep')}>保留我的修改（保存时覆盖新版本）</button>
        </>}
      </Notice>}
      <Chapters after={{ review: <DayFreeChatCard key={`${workbook.id}:${date}:${zen ? 'zen' : 'raw'}`} workbook={workbook} date={date} zen={zen} hasTrades={review.trades.length > 0} /> }}>
        {(id) => {
          switch (id) {
            case 'overview': return <OverviewSection overview={draft.overview} onChange={(value) => patch('overview', value)} review={review} zen={zen} ai={ai} />;
            case 'key-trades': return <>
              {review.trades.length > 0 && <KlineReplayCard data-testid="day-kline-replay" className="jr-kline" trades={review.trades} zen={zen}
                workbookId={workbook.id} tradingDay={date} focusTradeId={focusTrade} onExcursionsUpdated={() => {
                  setCalendarTick((v) => v + 1);
                  void refreshReview();
                }} />}
              <ReferenceCharts reference={draft.reference} onChange={(value) => patch('reference', value)} day={date} onZoomChart={openGalleryAt} />
              <h3 className="jr-h3 jr-gap">当日逐笔交易时间线</h3>
              <TradeTimeline trades={review.trades} zen={zen} redLines={review.discipline.red_lines} focusId={focusTrade} onOpenTrade={setDrawerId}
                drafts={tradeDrafts} onSaveReview={saveTradeReview} bestTradeId={review.performance.best_trade_id}
                onDismissDraft={(item) => setDismissedState((set) => new Set(set).add(tradeDraftId(item)))}
                onOpenAttachment={(tradeId, index) => {
                  const attachment = review.trades.find((trade) => trade.id === tradeId)?.attachments[index];
                  if (attachment) openGalleryAt(`${tradeId}:${attachment.attachment_id}`);
                }} onZoom={onZoom} />
            </>;
            case 'execution': return <ExecutionSection execution={draft.execution} onChange={(value) => patch('execution', value)} review={review} onFocusTrade={openTradeInTimeline} zen={zen} ai={ai} />;
            case 'behavior': return <BehaviorSection review={review} zen={zen} />;
            case 'review': return <ReviewSection conclusion={draft.conclusion} onChange={(value) => patch('conclusion', value)} review={review} onFocusTrade={openTradeInTimeline}
              onJumpTrade={jumpFromReflection} zen={zen} ai={ai} />;
            case 'scratchpad': return <ScratchpadSection markdown={draft.scratchpad.markdown} onChange={(markdown) => patch('scratchpad', { markdown })} onZoom={onZoom} />;
            default: return null;
          }
        }}
      </Chapters>
      <div className="jr-savebar" data-visible={dirty}>
        <span>本日复盘有未保存修改{pending.length > 0 && ` · ${pending.length} 处 AI 草稿待确认`}</span>
        <button type="button" className="jr-btn jr-btn-primary" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}保存本日复盘
        </button>
      </div>
      {returnTo && <div className="jr-backpill" role="group" aria-label="返回复盘结论">
        <button type="button" className="jr-backpill-go" onClick={returnToReview}><CornerUpLeft size={15} aria-hidden="true" />回到 05 复盘结论</button>
        <button type="button" className="jr-backpill-x" aria-label="关闭返回提示" onClick={() => setReturnTo(null)}><X size={14} aria-hidden="true" /></button>
      </div>}
    </>}
    <PriorDayDependencyDialog date={date} dependencies={priorDeps} onClose={() => setPriorDeps(null)}
      onParallel={() => { setPriorDeps(null); diagnose(); }}
      onJump={(day) => { setPriorDeps(null); onPickDate(day); }} />
    {drawerId && <TradeDrawer key={drawerId} tradeId={drawerId} zen={zen} onClose={() => setDrawerId(null)}
      onSaved={(trade: TradeDetail) => {
        setReviewState((current) => current ? { ...current, trades: current.trades.map((item) => item.id === trade.id ? trade : item) } : current);
        setCalendarTick((v) => v + 1);
        void refreshReview();
      }}
      onOpenDay={(day) => { setDrawerId(null); onPickDate(day); }} onZoom={onZoom} onGallery={onGallery} />}
  </div>;
}

function AIControls({ run, elapsed, useSearch, onUseSearch, disabled, onDiagnose, onCancel }: {
  run: AIRun | null; elapsed: number; useSearch: boolean; onUseSearch: (value: boolean) => void; disabled: boolean; onDiagnose: () => void; onCancel: () => void;
}) {
  if (run) {
    const statuses = Object.entries(run.sections) as [DiagnoseSection, SectionStatus][];
    const done = statuses.filter(([, status]) => status !== 'pending').length;
    return <span className="jr-ai-running" role="status">
      <Loader2 className="jr-spin" size={15} aria-hidden="true" />AI 诊断中 · <b>{elapsed}s</b> · {done}/{statuses.length} 章
      <button type="button" className="jr-btn jr-btn-ghost" disabled={Boolean(run.cancelling)} onClick={onCancel}><X size={14} aria-hidden="true" />{run.cancelling ? '取消中…' : '取消'}</button>
    </span>;
  }
  return <span className="jr-ai-controls">
    <label className="jr-ai-search" title="允许 AI 检索当日宏观事件与公开参考（仅白名单来源，按收盘时间锁定）">
      <input type="checkbox" checked={useSearch} onChange={(event) => onUseSearch(event.target.checked)} />结合外部宏观/参考检索
    </label>
    <button type="button" className="jr-btn jr-btn-ai" disabled={disabled} onClick={onDiagnose}
      title={disabled ? '当日没有交易，无需诊断' : '并行生成 总览/结论、执行/纪律、关键交易 三章草稿；只填空白字段'}>
      <Sparkles size={15} aria-hidden="true" />AI 诊断本日
    </button>
  </span>;
}

function AIStatusBar({ run, pending, suggestions, tradeDrafts, latest, fillable, onAcceptAll, onFill, onRerun }: {
  run: AIRun | null; pending: number; suggestions: number; tradeDrafts: number; latest: DailyReview['latest_ai_run']; fillable: boolean;
  onAcceptAll: () => void; onFill: () => void; onRerun: () => void;
}) {
  const sections = run ? Object.entries(run.sections) as [DiagnoseSection, SectionStatus][] : [];
  const stale = Boolean(latest?.stale);
  if (!run && pending === 0 && suggestions === 0 && tradeDrafts === 0 && !fillable && !stale) return null;
  return <div className="jr-ai-status" role="status">
    <Sparkles size={14} aria-hidden="true" />
    {run && <span className="jr-ai-sections">{sections.map(([section, status]) => <span key={section} className={`is-${status}`}>
      {status === 'pending' ? <Loader2 className="jr-spin" size={12} aria-hidden="true" /> : status === 'done' ? '✓' : status === 'error' ? '!' : '–'} {SECTION_LABEL[section]}
    </span>)}</span>}
    {pending > 0 && <span><b>{pending}</b> 处 AI 草稿待确认</span>}
    {suggestions > 0 && <span><b>{suggestions}</b> 条与手写内容的对比建议</span>}
    {tradeDrafts > 0 && <span><b>{tradeDrafts}</b> 笔单笔草稿待审（02 关键交易）</span>}
    {latest && !run && <span className="jr-muted">上次诊断 {etClock(latest.created_at)} ET · {latest.model}{latest.zen_redacted ? ' · 隐私脱敏' : ''}</span>}
    {stale && !run && <span className="jr-ai-stale"><AlertTriangle size={13} aria-hidden="true" />诊断后数据已变更<button type="button" className="jr-link" onClick={onRerun}>重跑</button></span>}
    <span className="jr-spacer" />
    {fillable && <button type="button" className="jr-chip-btn" onClick={onFill}>填入上次诊断的空白字段</button>}
    {pending > 0 && <button type="button" className="jr-chip-btn jr-ai-accept-all" onClick={onAcceptAll}><CheckCheck size={14} aria-hidden="true" />全部采纳</button>}
  </div>;
}

interface HeaderProps {
  workbook: Workbook; date: string; review: DailyReview; draft: DailyReviewInput; zen: boolean; dirty: boolean; saving: boolean; ai: AIBinding;
  aiControls: React.ReactNode;
  /** Live AI ticker, mounted by the caller only while the day's run exists; sits under the title rule. */
  liveStream: React.ReactNode;
  onGrade: (grade: Grade) => void; onComment: (text: string) => void; onSave: () => void; onFocusTrade: (id: string) => void;
}

function DayHeader({ workbook, date, review, draft, zen, dirty, saving, ai, aiControls, liveStream, onGrade, onComment, onSave, onFocusTrade }: HeaderProps) {
  const perf = review.performance;
  const symbols = Array.from(new Set(review.trades.map((trade) => trade.symbol))).join(' / ');
  const grade = draft.overview.daily_grade;
  const shown: Grade = grade === 'NONE' ? review.discipline.suggested_grade : grade;
  const best = review.trades.find((trade) => trade.id === perf.best_trade_id) ?? null;
  const ordered = [...review.trades].sort((a, b) => a.opened_at.localeCompare(b.opened_at));
  const label = (id: string) => { const i = ordered.findIndex((trade) => trade.id === id); return i >= 0 ? `第 ${i + 1} 笔` : id; };
  const breaches = review.discipline.red_lines.filter((line) => line.status === 'BREACHED');
  const rated = review.trades.filter((trade) => trade.grade !== 'NONE').length;
  const fmt = (key: keyof typeof RED_LINE_META, value: string) => RED_LINE_META[key].unit === 'money' ? money(value, zen) : `${numText(value, 1)}${RED_LINE_META[key].suffix}`;
  const macro = review.macro_events ?? [];
  const deepest = perf.deepest_net_loss ?? null;

  return <header className="jr-dayhead">
    <div className="jr-dayhead-title">
      <div>
        <h2 className="jr-day-title">{dayTitle(date)} <span className="jr-muted">({date.slice(0, 4)}{symbols && ` · ${symbols}`})</span></h2>
        <p className="jr-day-book"><KindBadge kind={workbook.kind} /> {workbook.name}
          {macro.map((event, index) => <span key={`${event.title}-${index}`} className={`jr-macro${/high|高/i.test(event.impact) ? ' is-high' : ''}`}
            title={`${event.title}${event.impact ? ` · 影响 ${event.impact}` : ''}${event.source ? ` · 来源 ${event.source}` : ''}`}>
            <AlertTriangle size={12} aria-hidden="true" />{event.category || event.title}{event.time_et && ` ${event.time_et} ET`}
          </span>)}
        </p>
      </div>
      <div className="jr-dayhead-actions">
        {dirty && <span className="jr-dirty">未保存</span>}
        {aiControls}
        <button type="button" className="jr-btn jr-btn-primary" disabled={!dirty || saving} onClick={onSave}>
          {saving ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}保存本日复盘
        </button>
      </div>
    </div>

    {liveStream}

    <div className="jr-dayhead-grid">
      <section className={`jr-grade-card${shown === 'F' ? ' is-f' : ''}`} aria-label="当日评级">
        <GradeSeal grade={shown} size="lg" />
        <div className="jr-grade-info">
          <label className="jr-inline">
            <span className="jr-field-label">当日评级</span>
            <select value={grade} onChange={(event) => onGrade(event.target.value as Grade)}>
              {GRADES.map((entry) => <option key={entry} value={entry}>{entry === 'NONE' ? `自动建议（${review.discipline.suggested_grade === 'NONE' ? '无' : review.discipline.suggested_grade}）` : entry}</option>)}
            </select>
          </label>
          {breaches.length > 0
            ? <ul className="jr-breaches">{breaches.map((line) => <li key={line.key}>
              <b>{RED_LINE_META[line.key].title}</b> {fmt(line.key, line.actual)} 超 {fmt(line.key, line.threshold)}
              {line.trade_i_ds.slice(0, 3).map((id) => <button key={id} type="button" className="jr-link" onClick={() => onFocusTrade(id)}>{label(id)}</button>)}
            </li>)}</ul>
            : <p className="jr-muted">{review.trades.length ? `${review.trades.length} 笔交易未触碰硬性红线` : '当日无交易'}</p>}
        </div>
      </section>

      {best && <section className="jr-best-card" aria-label="单笔影响最大">
        <p className="jr-best-label"><Trophy size={16} aria-hidden="true" /> 单笔影响最大</p>
        <p className={`jr-best-val ${toneClass(best.net_pnl)}`}>{money(best.net_pnl, zen, true)}</p>
        <p className="jr-best-meta">{etClock(best.opened_at)} · {best.symbol} · {best.setup_tags[0] ?? best.trade_style} · {rText(best.realized_r)}</p>
        {review.trades.length > 1 && <p className="jr-best-meta">其余 {review.trades.length - 1} 笔合计 <b className={toneClass(subtractDecimals(perf.net_pnl, best.net_pnl))}>{money(subtractDecimals(perf.net_pnl, best.net_pnl), zen, true)}</b></p>}
        <button type="button" className="jr-link" onClick={() => onFocusTrade(best.id)}>查看这笔<ArrowRight size={13} aria-hidden="true" /></button>
      </section>}

      <div className="jr-comment-card">
        <AIField ai={ai} k="overview.grade_comment">
          <ReadEditText label="评级点评" zen={zen} rows={3} value={draft.overview.grade_comment}
            header={<span className="jr-field-label jr-inline"><PenLine size={13} aria-hidden="true" />评级点评</span>}
            placeholder="为什么是这个评级？哪条纪律守住了 / 破了？" onChange={onComment} />
        </AIField>
      </div>
    </div>

    <dl className="jr-day-stats">
      <div><dt>当日净收益</dt><dd className={toneClass(perf.net_pnl)}>{money(perf.net_pnl, zen, true)}</dd></div>
      <div><dt>R 合计</dt><dd className={toneClass(perf.realized_r)}>{rText(perf.realized_r)}</dd></div>
      <div><dt>当日最深净亏</dt><dd className={deepest ? toneClass(deepest) : undefined}>{money(deepest, zen, true)}</dd></div>
      <div><dt>Trades</dt><dd>{perf.trade_count} 笔</dd></div>
      <div><dt>Win Rate</dt><dd>{pctText(perf.win_rate, 0)}</dd></div>
      <div><dt>单笔已评级</dt><dd>{rated}/{review.trades.length}</dd></div>
      <div className="jr-day-seq"><PnLSequence values={perf.pnl_sequence} zen={zen} /></div>
    </dl>
  </header>;
}

/** Sticky chapter pills with scroll sync that subtracts the sticky bar height (fixes ref. 21/22 misalignment). */
function Chapters({ children, after }: { children: (id: SectionID) => React.ReactNode; after?: Partial<Record<SectionID, React.ReactNode>> }) {
  const navRef = useRef<HTMLElement>(null);
  const [active, setActive] = useState<SectionID>('overview');
  const lockUntil = useRef(0);
  const pinned = useRef<SectionID | null>(null);
  const [stickyHeight, setStickyHeight] = useState(56);

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const observer = new ResizeObserver(() => setStickyHeight(nav.getBoundingClientRect().height));
    observer.observe(nav);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let frame = 0;
    const compute = () => {
      frame = 0;
      if (performance.now() < lockUntil.current) return;
      const nav = navRef.current;
      if (!nav) return;
      const navBottom = nav.getBoundingClientRect().bottom;
      // A chapter is current once its top crosses the sticky bar plus the scroll margin (with slack for rounding).
      const line = navBottom + 24;
      const pinnedEl = pinned.current && document.getElementById(`jr-sec-${pinned.current}`);
      if (pinned.current && pinnedEl) {
        const top = pinnedEl.getBoundingClientRect().top;
        // Keep an explicitly chosen chapter while it still sits near the top (e.g. short last chapters).
        if (top >= navBottom - 8 && top <= window.innerHeight * 0.5) { setActive(pinned.current); return; }
        pinned.current = null;
      }
      let current: SectionID = SECTIONS[0].id;
      for (const section of SECTIONS) {
        const element = document.getElementById(`jr-sec-${section.id}`);
        if (element && element.getBoundingClientRect().top <= line) current = section.id;
      }
      setActive(current);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(compute); };
    const release = () => { lockUntil.current = 0; schedule(); };
    // Any direct user scroll input ends the programmatic pin so geometry decides again.
    const userScroll = () => { pinned.current = null; lockUntil.current = 0; };
    window.addEventListener('wheel', userScroll, { passive: true });
    window.addEventListener('touchmove', userScroll, { passive: true });
    window.addEventListener('keydown', userScroll);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('scrollend', release);
    compute();
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scrollend', release);
      window.removeEventListener('wheel', userScroll);
      window.removeEventListener('touchmove', userScroll);
      window.removeEventListener('keydown', userScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  function jump(id: SectionID) {
    const element = document.getElementById(`jr-sec-${id}`);
    if (!element) return;
    setActive(id);
    pinned.current = id;
    lockUntil.current = performance.now() + 900;
    element.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    element.focus({ preventScroll: true });
  }

  return <div className="jr-chapters" style={{ '--jr-sticky': `${Math.ceil(stickyHeight) + 12}px` } as React.CSSProperties}>
    <nav ref={navRef} className="jr-chapter-nav" aria-label="复盘章节">
      <ul>{SECTIONS.map((section) => <li key={section.id}>
        <button type="button" aria-current={active === section.id ? 'true' : undefined} onClick={() => jump(section.id)}>
          <span className="jr-chap-no">{section.no}</span><span className="jr-chap-cn">{section.cn}</span>
        </button>
      </li>)}</ul>
    </nav>
    {SECTIONS.map((section) => <Fragment key={section.id}>
      <section id={`jr-sec-${section.id}`} tabIndex={-1} className="jr-chapter" aria-labelledby={`jr-sec-${section.id}-title`}>
        <header className="jr-chapter-head">
          <span className="jr-chap-big">{section.no}</span>
          <h2 id={`jr-sec-${section.id}-title`}><span className="jr-chap-en">{section.en}</span>{section.cn}</h2>
        </header>
        {children(section.id)}
      </section>
      {after?.[section.id]}
    </Fragment>)}
  </div>;
}
