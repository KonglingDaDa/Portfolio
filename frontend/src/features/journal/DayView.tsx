import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Loader2, PenLine, Save, Sparkles, Trophy, Undo2 } from 'lucide-react';
import { api, attachmentURL } from '../../contracts/api';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import type { DailyReview, DailyReviewInput, Grade, ReferenceReview, TradeDetail, Unit, Workbook } from '../../contracts/types';
import { dayTitle, etClock, money, numText, pctText, rText, subtractDecimals, toneClass } from './format';
import { attachmentItems, draftsOf } from './JournalGallery';
import type { GalleryItem } from './JournalGallery';
import { describeError, GRADES, isAbort, RED_LINE_META, SECTIONS } from './labels';
import type { SectionID } from './labels';
import { ReferenceCharts, TradeTimeline } from './KeyTrades';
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

const inputOf = (review: DailyReview): DailyReviewInput => ({
  overview: review.overview, reference: review.reference, execution: review.execution, conclusion: review.conclusion, scratchpad: review.scratchpad,
});
const same = (a: DailyReviewInput, b: DailyReviewInput) => JSON.stringify(a) === JSON.stringify(b);

interface DraftState { key: string; dirty: boolean; value: DailyReviewInput }

/** Unsaved drafts survive switching days/sheets during the session. */
const draftCache = new Map<string, DraftState>();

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

type DayNotice = { tone: 'ok' | 'error' | 'info'; text: string };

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
  const key = `${workbook.id}:${date}`;
  const lifetime = useEditorLifetime();
  const [review, setReview] = useState<DailyReview | null>(null);
  const [draftState, setDraft] = useState<DraftState | null>(null);
  const currentDraft = useRef<DraftState | null>(null);
  const ownedDraft = draftState?.key === key ? draftState : null;
  const draft = ownedDraft?.value ?? null;
  const dirty = ownedDraft?.dirty ?? false;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error' | 'info'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);
  const [undo, setUndo] = useState<DailyReviewInput | null>(null);
  const [revision, setRevision] = useState(0);
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [focusTrade, setFocusTrade] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null); setNotice(null); setUndo(null); setFocusTrade(null);
    api.getDailyReview(workbook.id, date, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.workbook_id !== workbook.id || result.trading_day !== date) {
        setError('读取结果不属于当前工作表和日期。');
        setLoading(false);
        return;
      }
      setReview(result);
      const value = inputOf(result);
      const cached = draftCache.get(key);
      if (cached?.key === key && cached.dirty && !same(cached.value, value)) {
        setDraft(cached);
        setNotice({ tone: 'info', text: '已恢复本日未保存的草稿。' });
      } else setDraft({ key, dirty: false, value });
      setLoading(false);
    }, (reason: unknown) => {
      if (controller.signal.aborted || isAbort(reason)) return;
      setError(describeError(reason, '读取单日复盘')); setLoading(false);
    });
    return () => controller.abort();
  }, [workbook.id, date, key, revision]);

  useLayoutEffect(() => {
    currentDraft.current = ownedDraft;
    if (!ownedDraft || ownedDraft.key !== key) return;
    if (ownedDraft.dirty) draftCache.set(key, ownedDraft); else draftCache.delete(key);
  }, [ownedDraft, key]);

  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);

  function makeDraft(value: DailyReviewInput): DraftState {
    return { key, value, dirty: !review || !same(value, inputOf(review)) };
  }

  function patch<K extends keyof DailyReviewInput>(field: K, value: DailyReviewInput[K]) {
    setDraft((current) => current?.key === key ? makeDraft({ ...current.value, [field]: value }) : current);
  }

  async function save() {
    const submitted = currentDraft.current;
    const signal = lifetime.current;
    if (saving || diagnosing || !signal || signal.aborted || submitted?.key !== key || !submitted.dirty) return;
    setSaving(true); setNotice(null);
    try {
      const saved = await api.updateDailyReview(workbook.id, date, submitted.value);
      if (saved.workbook_id !== workbook.id || saved.trading_day !== date) throw new Error('保存结果不属于当前工作表和日期。');
      if (signal.aborted) {
        // A save may finish after navigation. Never delete a newer draft for that day.
        if (draftCache.get(key) === submitted) draftCache.delete(key);
        return;
      }
      const baseline = inputOf(saved);
      setReview(saved);
      setDraft((current) => {
        if (current?.key !== key) return current;
        const value = current === submitted ? baseline : current.value;
        return { key, value, dirty: !same(value, baseline) };
      });
      setUndo(null);
      setNotice({ tone: 'ok', text: `${date} 复盘已保存。` });
    } catch (reason) {
      if (!signal.aborted) setNotice({ tone: 'error', text: describeError(reason, '保存本日复盘') });
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  async function diagnose() {
    const signal = lifetime.current;
    if (diagnosing || saving || !signal || signal.aborted || currentDraft.current?.key !== key) return;
    setDiagnosing(true); setNotice(null);
    try {
      const ai = await api.diagnoseDay({ workbook_id: workbook.id, trading_day: date }, signal);
      const current = currentDraft.current;
      if (signal.aborted || current?.key !== key) return;
      const value = current.value;
      setUndo(value);
      setDraft(makeDraft({
        ...value,
        overview: { ...value.overview, executive_summary: ai.executive_summary || value.overview.executive_summary, edge_note: ai.edge_note || value.overview.edge_note, danger_note: ai.danger_note || value.overview.danger_note },
        execution: { notes: [...value.execution.notes, ...ai.execution_notes] },
        conclusion: { ...value.conclusion, lessons: [...value.conclusion.lessons, ...ai.lessons] },
      }));
      setNotice({ tone: 'info', text: `AI 草稿已填入：总结 / EDGE / DANGER 已更新，追加 ${ai.execution_notes.length} 条执行评语与 ${ai.lessons.length} 条教训（尚未保存）。` });
    } catch (reason) {
      if (!signal.aborted) setNotice({ tone: 'error', text: describeError(reason, 'AI 诊断') });
    } finally {
      if (!signal.aborted) setDiagnosing(false);
    }
  }

  const openTradeInTimeline = useCallback((id: string) => {
    setFocusTrade(null);
    requestAnimationFrame(() => setFocusTrade(id));
  }, []);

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

  return <div className="jr-day">
    <WeekStrip workbookId={workbook.id} date={date} onPick={onPickDate} onJump={(direction) => void jumpToTradeDay(direction)} jumping={jumping}
      zen={zen} unit={unit} revision={revision} />
    {loading && !review && <p className="jr-muted jr-inline"><Loader2 className="jr-spin" size={16} aria-hidden="true" />正在读取 {date} 复盘…</p>}
    {error && <Notice tone="error">{error} <button type="button" className="jr-link" onClick={() => setRevision((v) => v + 1)}>重试</button></Notice>}
    {review && draft && <>
      <DayHeader workbook={workbook} date={date} review={review} draft={draft} zen={zen} dirty={dirty} saving={saving} diagnosing={diagnosing}
        onGrade={(daily_grade) => patch('overview', { ...draft.overview, daily_grade })}
        onComment={(grade_comment) => patch('overview', { ...draft.overview, grade_comment })}
        onSave={() => void save()} onDiagnose={() => void diagnose()} onFocusTrade={openTradeInTimeline} />
      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
        {notice.text}{undo && notice.tone === 'info' && <> <button type="button" className="jr-link" onClick={() => { setDraft(makeDraft(undo)); setUndo(null); setNotice(null); }}><Undo2 size={13} aria-hidden="true" />撤销 AI 填充</button></>}
      </Notice>}
      <Chapters>
        {(id) => {
          switch (id) {
            case 'overview': return <OverviewSection overview={draft.overview} onChange={(value) => patch('overview', value)} review={review} zen={zen} />;
            case 'key-trades': return <>
              <ReferenceCharts reference={draft.reference} onChange={(value) => patch('reference', value)} day={date} onZoomChart={openGalleryAt} />
              <h3 className="jr-h3 jr-gap">当日逐笔交易时间线</h3>
              <TradeTimeline trades={review.trades} zen={zen} redLines={review.discipline.red_lines} focusId={focusTrade} onOpenTrade={setDrawerId}
                onOpenAttachment={(tradeId, index) => {
                  const attachment = review.trades.find((trade) => trade.id === tradeId)?.attachments[index];
                  if (attachment) openGalleryAt(`${tradeId}:${attachment.attachment_id}`);
                }} />
            </>;
            case 'execution': return <ExecutionSection execution={draft.execution} onChange={(value) => patch('execution', value)} review={review} onFocusTrade={openTradeInTimeline} />;
            case 'behavior': return <BehaviorSection review={review} zen={zen} />;
            case 'review': return <ReviewSection conclusion={draft.conclusion} onChange={(value) => patch('conclusion', value)} review={review} onFocusTrade={openTradeInTimeline} />;
            case 'scratchpad': return <ScratchpadSection markdown={draft.scratchpad.markdown} onChange={(markdown) => patch('scratchpad', { markdown })} onZoom={onZoom} />;
            default: return null;
          }
        }}
      </Chapters>
      <div className="jr-savebar" data-visible={dirty}>
        <span>本日复盘有未保存修改</span>
        <button type="button" className="jr-btn jr-btn-primary" disabled={!dirty || saving || diagnosing} onClick={() => void save()}>
          {saving ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}保存本日复盘
        </button>
      </div>
    </>}
    {drawerId && <TradeDrawer key={drawerId} tradeId={drawerId} zen={zen} onClose={() => setDrawerId(null)}
      onSaved={(trade: TradeDetail) => setReview((current) => current ? { ...current, trades: current.trades.map((entry) => entry.id === trade.id ? { ...trade, executions: entry.executions } : entry) } : current)}
      onOpenDay={(day) => { setDrawerId(null); onPickDate(day); }} onZoom={onZoom} onGallery={onGallery} />}
  </div>;
}

interface HeaderProps {
  workbook: Workbook; date: string; review: DailyReview; draft: DailyReviewInput; zen: boolean; dirty: boolean; saving: boolean; diagnosing: boolean;
  onGrade: (grade: Grade) => void; onComment: (text: string) => void; onSave: () => void; onDiagnose: () => void; onFocusTrade: (id: string) => void;
}

function DayHeader({ workbook, date, review, draft, zen, dirty, saving, diagnosing, onGrade, onComment, onSave, onDiagnose, onFocusTrade }: HeaderProps) {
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

  return <header className="jr-dayhead">
    <div className="jr-dayhead-title">
      <div>
        <h2 className="jr-day-title">{dayTitle(date)} <span className="jr-muted">({date.slice(0, 4)}{symbols && ` · ${symbols}`})</span></h2>
        <p className="jr-day-book"><KindBadge kind={workbook.kind} /> {workbook.name}</p>
      </div>
      <div className="jr-dayhead-actions">
        {dirty && <span className="jr-dirty">未保存</span>}
        <button type="button" className="jr-btn jr-btn-ai" disabled={saving || diagnosing || review.trades.length === 0} onClick={onDiagnose}
          title={review.trades.length === 0 ? '当日没有交易，无需诊断' : '调用 AI 生成总结 / EDGE / DANGER / 执行评语 / 教训草稿'}>
          {diagnosing ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}AI 一键诊断本日
        </button>
        <button type="button" className="jr-btn jr-btn-primary" disabled={!dirty || saving || diagnosing} onClick={onSave}>
          {saving ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}保存本日复盘
        </button>
      </div>
    </div>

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

      <label className="jr-comment-card">
        <span className="jr-field-label jr-inline"><PenLine size={13} aria-hidden="true" />评级点评</span>
        <textarea rows={3} value={draft.overview.grade_comment} placeholder="为什么是这个评级？哪条纪律守住了 / 破了？" onChange={(event) => onComment(event.target.value)} />
      </label>
    </div>

    <dl className="jr-day-stats">
      <div><dt>当日净收益</dt><dd className={toneClass(perf.net_pnl)}>{money(perf.net_pnl, zen, true)}</dd></div>
      <div><dt>R 合计</dt><dd className={toneClass(perf.realized_r)}>{rText(perf.realized_r)}</dd></div>
      <div><dt>Trades</dt><dd>{perf.trade_count} 笔</dd></div>
      <div><dt>Win Rate</dt><dd>{pctText(perf.win_rate, 0)}</dd></div>
      <div><dt>单笔已评级</dt><dd>{rated}/{review.trades.length}</dd></div>
      <div className="jr-day-seq"><PnLSequence values={perf.pnl_sequence} zen={zen} /></div>
    </dl>
  </header>;
}

/** Sticky chapter pills with scroll sync that subtracts the sticky bar height (fixes ref. 21/22 misalignment). */
function Chapters({ children }: { children: (id: SectionID) => React.ReactNode }) {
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
    {SECTIONS.map((section) => <section key={section.id} id={`jr-sec-${section.id}`} tabIndex={-1} className="jr-chapter" aria-labelledby={`jr-sec-${section.id}-title`}>
      <header className="jr-chapter-head">
        <span className="jr-chap-big">{section.no}</span>
        <h2 id={`jr-sec-${section.id}-title`}><span className="jr-chap-en">{section.en}</span>{section.cn}</h2>
      </header>
      {children(section.id)}
    </section>)}
  </div>;
}
