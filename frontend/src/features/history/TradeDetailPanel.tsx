import { useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent } from 'react';
import { ArrowLeftRight, ArrowUpRight, CandlestickChart, Check, ClipboardPaste, Copy, Images, Layers, Loader2, Pencil, Sparkles, Trash2 } from 'lucide-react';
import { AttachmentLightbox } from '../../components/attachments/AttachmentLightbox';
import { ACCEPT_ATTR, imagesFromClipboard, partitionImages, rejectedMessage } from '../../components/attachments/gallery';
import { entryOrderLabel, openTypeLabel, signalLabel } from '../../components/trade/labels';
import { missingReviewParts, patchReview, reviewErrorText } from '../../components/trade/review';
import { TradeAIDraftCard } from '../../components/trade/TradeAIDraftCard';
import { TradeGalleryGrid } from '../../components/trade/TradeGalleryGrid';
import { TradeReviewNotes } from '../../components/trade/TradeReviewNotes';
import { KlineReplayCard } from '../../components/charts/KlineReplayCard';
import { PriceRuler } from '../../components/ui/PriceRuler';
import { api } from '../../contracts/api';
import type { Decimal, TradeAIDraft, TradeAttachmentInput, TradeDetail, TradeReviewPatch, Workbook } from '../../contracts/types';
import { tradeToInput } from '../journal/tradeMath';
import { neg, parseDec, sign, toFixed } from '../statistics/shared/decimal';
import { fmtMoney, fmtPrice, fmtQty, fmtR, holdMinutes, toneClass } from '../statistics/shared/format';
import { errorText } from '../statistics/shared/hooks';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import { holdLabel, sessionName, UNSET_FILTER, weekdayName } from '../statistics/shared/labels';
import { AdherenceBadge, DirectionBadge, ErrorBanner, GradeBadge, Loading, StyleBadge } from '../statistics/shared/ui';
import { etDate, etFull, holdBucketOf, positionPath, sessionOf, splitTradeNotes } from './dossier';
import { QuickEdit } from './QuickEdit';
import { CloseOutcomePill } from '../../components/trade/CloseOutcomePill';

interface Props {
  id: string; zen: boolean; workbooks: readonly Workbook[];
  onEdit: (id: string) => void; onDeleted: (id: string) => void; onOpenDay: (trade: TradeDetail) => void;
  onUpdated: (trade: TradeDetail) => void; onFilter: (patch: Record<string, string>) => void;
  /** Called once, after the loaded dossier has rendered (the list uses it to scroll the dossier into view). */
  onReady?: (id: string) => void;
}

const negR = (value: Decimal | null) => { const d = parseDec(value); return d && sign(d) > 0 ? fmtR(toFixed(neg(d), 6)) : fmtR(value); };
function refAlignedBadge(v: number | null) {
  if (v === 1) return <span className="dz-chip is-ok"><Check size={11} aria-hidden="true" />一致</span>;
  if (v === -1) return <span className="dz-chip is-warn">不一致</span>;
  return <span className="ix-quiet">未对照</span>;
}

/** How the realized R was obtained (or why it is missing). */
function rModeLabel(t: TradeDetail) {
  if (t.realized_r !== null) return t.is_manual_r ? '手填 R' : '按首仓止损精算';
  return t.closed_at ? '缺 R：未填初始止损' : '持仓中';
}

/**
 * Flat Bento dossier of one trade: every TradeDetail field grouped into an eyebrow and three core tiles,
 * then a content-driven lower half: the full fill table only for multi-leg trades (a one-line open/close
 * summary otherwise), the 交易心得 | 经验总结 cards, and a two-column gallery. A trade with none of
 * those collapses into one 44px "待补全复盘" bar with quick-edit and AI drafting.
 */
export function TradeDetailPanel({ id, zen, workbooks, onEdit, onDeleted, onOpenDay, onUpdated, onFilter, onReady }: Props) {
  const [trade, setTrade] = useState<TradeDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [noteImage, setNoteImage] = useState<{ src: string; alt: string } | null>(null);
  const [uploading, setUploading] = useState(0);
  const [aiDraft, setAiDraft] = useState<TradeAIDraft | null>(null);
  const [showKline, setShowKline] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const lifetime = useEditorLifetime();

  useEffect(() => {
    const controller = new AbortController();
    api.getTrade(id, controller.signal).then((result) => { if (!controller.signal.aborted && result.id === id) setTrade(result); },
      (e: unknown) => { if (!controller.signal.aborted) setError(errorText(e)); });
    return () => controller.abort();
  }, [id]);

  const loaded = trade !== null;
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => { if (loaded) ready.current?.(id); }, [loaded, id]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 2400);
    return () => window.clearTimeout(timer);
  }, [flash]);

  async function remove() {
    if (!armed) { setArmed(true); return; }
    setDeleting(true);
    try { await api.deleteTrade(id); onDeleted(id); } catch (e) { setError(errorText(e)); setDeleting(false); setArmed(false); }
  }
  async function copyId(value: string) {
    try { await navigator.clipboard.writeText(value); setFlash('交易 ID 已复制'); } catch { setFlash(`复制失败，请手动选择：${value}`); }
  }

  function accept(updated: TradeDetail, message: string) {
    setTrade(updated);
    setFlash(message);
    onUpdated(updated);
  }

  /** Appends screenshots through the full PUT (the review PATCH never touches attachments). */
  async function addImages(files: File[]) {
    const signal = lifetime.current;
    if (!trade || files.length === 0 || uploading > 0 || !signal || signal.aborted) return;
    setUploading(files.length); setError(null);
    try {
      const uploaded = [];
      for (const file of files) uploaded.push(await api.uploadAttachment(file, signal));
      const existing: TradeAttachmentInput[] = trade.attachments.map((a, index) => ({ attachment_id: a.attachment_id, category: a.category, caption: a.caption, sort_order: index }));
      const added: TradeAttachmentInput[] = uploaded.map((a, index) => ({
        attachment_id: a.id, category: existing.length + index === 0 ? 'ENTRY' : 'REVIEW', caption: '', sort_order: existing.length + index,
      }));
      const input = tradeToInput(trade, { attachments: [...existing, ...added] });
      delete input.screenshot_attachment_id;
      const result = await api.updateTrade(trade.id, input, signal);
      const updated = result.trades.find((entry) => entry.id === trade.id);
      if (signal.aborted) return;
      if (!updated) throw new Error('保存结果不属于当前交易。');
      accept(updated, `已添加 ${uploaded.length} 张截图`);
    } catch (e) {
      if (!signal.aborted) setError(reviewErrorText(e, '添加截图'));
    } finally {
      if (!signal.aborted) setUploading(0);
    }
  }

  function onPaste(event: ClipboardEvent<HTMLElement>) {
    if (event.defaultPrevented || editing) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, [contenteditable="true"]')) return;
    const { files, rejected } = imagesFromClipboard(event);
    if (rejected) setFlash(rejectedMessage(rejected));
    if (files.length === 0) return;
    event.preventDefault();
    void addImages(files);
  }

  async function draftWithAI() {
    const signal = lifetime.current;
    if (!trade || drafting || !signal || signal.aborted) return;
    setDrafting(true); setError(null);
    try {
      const draft = await api.diagnoseTrade({ trade_id: trade.id }, signal);
      if (signal.aborted) return;
      if (draft.trade_id !== trade.id) throw new Error('AI 草稿不属于当前交易。');
      setAiDraft(draft);
    } catch (e) {
      if (!signal.aborted) setError(reviewErrorText(e, 'AI 起草'));
    } finally {
      if (!signal.aborted) setDrafting(false);
    }
  }

  async function adoptDraft(patch: TradeReviewPatch) {
    if (!trade) return;
    const updated = await patchReview(trade, patch);
    setAiDraft(null);
    accept(updated, 'AI 草稿已采纳，该行与顶部汇总已刷新');
  }

  /** After a MAE/MFE backfill: re-read the trade so the price ruler, the six price rows and the list row update. */
  async function refreshAfterBackfill(updated: number) {
    const signal = lifetime.current;
    if (!signal || signal.aborted) return;
    try {
      const fresh = await api.getTrade(id, signal);
      if (signal.aborted || fresh.id !== id) return;
      if (updated > 0) accept(fresh, 'MAE/MFE 已回填，价格标尺已刷新');
      else setTrade(fresh);
    } catch (e) {
      if (!signal.aborted) setError(errorText(e));
    }
  }

  const replayTrades = useMemo(() => (trade ? [trade] : []), [trade]);

  if (error && !trade) return <ErrorBanner message={error} />;
  if (!trade) return <Loading label="正在读取交易档案…" />;

  const t = trade;
  const book = workbooks.find((w) => w.id === t.workbook_id);
  const notes = splitTradeNotes(t.notes_md);
  const hasMultiLegs = t.executions.length > 2;
  const hasNotes = Boolean(notes.notes || t.lesson_summary_md.trim());
  const hasMedia = t.attachments.length > 0;
  const bare = !hasMultiLegs && !hasNotes && !hasMedia;
  const missing = missingReviewParts(t);
  const legsOrdered = [...t.executions].sort((a, b) => a.sort_order - b.sort_order || a.executed_at.localeCompare(b.executed_at));
  const path = positionPath(t);
  const crossDay = t.closed_at !== null && etDate(t.opened_at) !== etDate(t.closed_at);
  const session = sessionOf(t.opened_at);
  const hold = holdBucketOf(t.opened_at, t.closed_at);
  const rMode = rModeLabel(t);
  const qtyStory = path.firstQty && path.maxQty && path.firstQty !== path.maxQty ? `${path.firstQty} → ${path.maxQty} 手` : `${fmtQty(t.total_qty)} 手`;
  const titleId = `dz-${t.id}`;

  return (
    <article className="dz" aria-labelledby={titleId} onPaste={onPaste} aria-busy={uploading > 0 || undefined}>
      <header className="dz-head">
        <div className="dz-id">
          <h2 id={titleId} className="dz-title"><b>{t.trading_day}</b><span>{weekdayName(t.weekday)}</span>
            <span className="dz-sym">{t.symbol}{t.raw_symbol !== t.symbol && <small>{t.raw_symbol}</small>}</span></h2>
          <span className="dz-book" title={`工作表 ID ${t.workbook_id}`}><Layers size={12} aria-hidden="true" />{book ? `${book.name} · ${book.kind}` : t.workbook_id}</span>
          <DirectionBadge direction={t.direction} /><StyleBadge style={t.trade_style} /><GradeBadge grade={t.grade} size="sm" /><AdherenceBadge value={t.plan_adherence} />
          {t.closed_at && <span data-testid="detail-close-outcome"><CloseOutcomePill value={t.close_outcome} size="sm" /></span>}
          {t.import_batch_id
            ? <button type="button" className="dz-chip is-link" onClick={() => onFilter({ batch: t.import_batch_id ?? '' })} title={`只看批次 ${t.import_batch_id}`}>CSV 批次 #{t.import_batch_id.slice(-6)}</button>
            : <span className="dz-chip">手工录入</span>}
          <button type="button" className="dz-chip is-link dz-copy" onClick={() => void copyId(t.id)} aria-label={`复制交易 ID ${t.id}`}>
            ID {t.id.slice(0, 10)}…<Copy size={11} aria-hidden="true" /></button>
        </div>
        <div className="dz-actions">
          <button type="button" className="ix-btn ix-btn-sm" aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
            <Pencil size={13} aria-hidden="true" />{editing ? '收起快编' : '内联快编'}</button>
          <button type="button" className="ix-btn ix-btn-sm" onClick={() => onEdit(t.id)} aria-description="去录入页修改价格与成交腿">
            <ArrowLeftRight size={13} aria-hidden="true" />编辑<span className="dz-btn-note" aria-hidden="true">录入页 · 成交腿</span></button>
          {!hasMedia && <button type="button" className="ix-btn ix-btn-sm" disabled={uploading > 0} onClick={() => fileInput.current?.click()}
            title="选择图片上传；也可以在详情区直接 Ctrl+V / ⌘V 粘贴截图">
            {uploading > 0 ? <Loader2 size={13} className="ix-spin" aria-hidden="true" /> : <ClipboardPaste size={13} aria-hidden="true" />}粘贴/上传截图</button>}
          {!bare && <button type="button" className="ix-btn ix-btn-sm dz-ai-btn" disabled={drafting} onClick={() => void draftWithAI()}>
            {drafting ? <Loader2 size={13} className="ix-spin" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}AI 起草</button>}
          <button type="button" className="ix-btn ix-btn-sm" data-testid="history-kline-toggle" aria-expanded={showKline} onClick={() => setShowKline((v) => !v)}><CandlestickChart size={13} aria-hidden="true" />{showKline ? '收起 K 线' : 'K 线回放'}</button>
          <button type="button" className="ix-btn ix-btn-sm" onClick={() => onOpenDay(t)}><ArrowUpRight size={13} aria-hidden="true" />打开 {t.trading_day.slice(5)} 复盘</button>
          <button type="button" className={`ix-btn ix-btn-sm ix-btn-danger${armed ? ' is-armed' : ''}`} disabled={deleting} onClick={() => void remove()} onBlur={() => setArmed(false)}>
            {deleting ? <Loader2 size={13} className="ix-spin" aria-hidden="true" /> : <Trash2 size={13} aria-hidden="true" />}{armed ? '再次点击确认删除' : '删除'}</button>
        </div>
      </header>
      <input ref={fileInput} type="file" accept={ACCEPT_ATTR} multiple hidden onChange={(event) => {
        const { accepted, rejected } = partitionImages(Array.from(event.target.files ?? []));
        event.target.value = '';
        if (rejected) setFlash(rejectedMessage(rejected));
        void addImages(accepted);
      }} />
      {(flash || error || uploading > 0) && <p className={`dz-flash${error ? ' is-error' : ''}`} role="status">{error ?? (uploading > 0 ? `正在上传 ${uploading} 张截图…` : flash)}</p>}

      <div className={`dz-tiles${editing ? ' is-editing' : ''}`}>
        <section className="dz-tile dz-a" aria-labelledby={`${titleId}-a`}>
          <h3 id={`${titleId}-a`}>盈亏与 R 核算</h3>
          <p className={`dz-big ${toneClass(t.net_pnl)}`}>{t.closed_at ? fmtMoney(t.net_pnl, zen) : '持仓中'}</p>
          <p className="dz-formula">毛 <b className={toneClass(t.gross_pnl)}>{fmtMoney(t.gross_pnl, zen)}</b> − 费 <b>{fmtMoney(t.total_fees, zen, false)}</b> = 净 <b className={toneClass(t.net_pnl)}>{fmtMoney(t.net_pnl, zen)}</b></p>
          <dl className="dz-kv">
            <div><dt>实际 R</dt><dd className={toneClass(t.realized_r)}>{fmtR(t.realized_r)} <small className={t.realized_r === null && t.closed_at ? 'ix-warn-text' : ''}>{rMode}</small></dd></div>
            <div><dt>计划 R</dt><dd>{fmtR(t.planned_r)}</dd></div>
            <div><dt>1R 风险</dt><dd>{fmtMoney(t.initial_risk_1r, zen, false)}</dd></div>
            <div><dt>仓位</dt><dd>{qtyStory}</dd></div>
            <div><dt>合约乘数快照</dt><dd>× {fmtQty(t.multiplier_snapshot)}</dd></div>
            <div><dt>截图</dt><dd><Images size={12} aria-hidden="true" /> {t.attachment_count} 张</dd></div>
          </dl>
        </section>

        {!editing && <>
          <section className="dz-tile dz-b" aria-labelledby={`${titleId}-b`}>
            <h3 id={`${titleId}-b`}>价格标尺 · 浮亏浮盈</h3>
            <PriceRuler size="sm" direction={t.direction} zen={zen} showIssues={false}
              prices={{ entry: t.avg_entry_price, exit: t.avg_exit_price, stop: t.initial_stop_price, target: t.target_price, mae: t.mae_price, mfe: t.mfe_price }}
              r={{ exit: t.realized_r, target: t.planned_r }} />
            <table className="dz-prices">
              <caption className="ix-visually-hidden">六个价位与对应 R</caption>
              <tbody>
                <PriceRow label="止损" price={t.initial_stop_price} r={t.initial_stop_price ? '−1.00R' : '—'} zen={zen} tone="neg" />
                <PriceRow label="MAE 最大浮亏" price={t.mae_price} r={negR(t.mae_r)} zen={zen} />
                <PriceRow label="入场均价" price={t.avg_entry_price} r="0R" zen={zen} tone="ink" />
                <PriceRow label="出场均价" price={t.avg_exit_price} r={fmtR(t.realized_r)} zen={zen} rTone={toneClass(t.realized_r)} />
                <PriceRow label="MFE 最大浮盈" price={t.mfe_price} r={fmtR(t.mfe_r)} zen={zen} />
                <PriceRow label="目标" price={t.target_price} r={fmtR(t.planned_r)} zen={zen} tone="pos" />
              </tbody>
            </table>
            <dl className="dz-kv dz-times">
              <div><dt>开仓 ET</dt><dd>{etFull(t.opened_at)}</dd></div>
              <div><dt>平仓 ET</dt><dd>{t.closed_at ? etFull(t.closed_at) : '持仓中'}{crossDay && <span className="dz-chip is-warn">跨日</span>}</dd></div>
              <div><dt>持仓时长</dt><dd>{holdMinutes(t.opened_at, t.closed_at)}{hold && <button type="button" className="dz-chip is-link" onClick={() => onFilter({ hold })}>{holdLabel[hold] ?? hold}</button>}</dd></div>
              <div><dt>美东时段</dt><dd><button type="button" className="dz-chip is-link" onClick={() => onFilter({ session })}>{sessionName(session)}</button></dd></div>
            </dl>
            {!hasMultiLegs && legsOrdered.length > 0 && <div className="dz-legline" role="group" aria-label="开平仓摘要">
              {legsOrdered.map((leg, index) => <span key={leg.id}>
                <b>{index === 0 ? '开' : '平'}</b>{etFull(leg.executed_at).slice(11)}
                <span className={`ix-pill ${leg.action === 'BUY' ? 'ix-dir-long' : 'ix-dir-short'}`}>{leg.action}</span>
                {fmtQty(leg.qty)} @ {fmtPrice(leg.price, zen)}{leg.leg_note && <small>{leg.leg_note}</small>}
              </span>)}
              <span className="dz-legline-fee">手续费 {fmtMoney(t.total_fees, zen, false)}</span>
            </div>}
          </section>

          <section className="dz-tile dz-c" aria-labelledby={`${titleId}-c`}>
            <h3 id={`${titleId}-c`}>盘面结构与全量标签</h3>
            <dl className="dz-kv dz-context">
              <div><dt>市场周期</dt><dd>{t.market_cycle
                ? <button type="button" className="dz-chip is-link" onClick={() => onFilter({ cycle: t.market_cycle })}>{t.market_cycle}</button>
                : <button type="button" className="dz-chip is-link is-muted" onClick={() => onFilter({ cycle: UNSET_FILTER })}>未填写</button>}</dd></div>
              <div><dt>Always-In</dt><dd>{t.always_in || <span className="ix-quiet">未填写</span>}</dd></div>
              <div><dt>信号 K 质量</dt><dd>{t.signal_bar_quality ? signalLabel(t.signal_bar_quality) : <span className="ix-quiet">未填写</span>}</dd></div>
              <div><dt>入场方式</dt><dd>{t.entry_order_type ? entryOrderLabel(t.entry_order_type) : <span className="ix-quiet">未填写</span>}</dd></div>
              <div><dt>开盘判断</dt><dd>{t.open_type ? openTypeLabel(t.open_type) : <span className="ix-quiet">未填写</span>}</dd></div>
              <div><dt>外部参考</dt><dd>{refAlignedBadge(t.ref_aligned)}</dd></div>
            </dl>
            <div className="dz-tags">
              <span className="dz-tags-label">Setup · {t.setup_tags.length}</span>
              {t.setup_tags.length ? t.setup_tags.map((s) => <button key={s} type="button" className="dz-tag" onClick={() => onFilter({ setup: s })} title={`只看 Setup：${s}`}>{s}</button>)
                : <span className="ix-quiet">未填写</span>}
            </div>
            <div className="dz-tags">
              <span className="dz-tags-label">错误 · {t.mistake_tags.length}</span>
              {t.mistake_tags.length ? t.mistake_tags.map((s) => <button key={s} type="button" className="dz-tag is-danger" onClick={() => onFilter({ mistake: s })} title={`只看错误：${s}`}>{s}</button>)
                : <span className="ix-quiet">无</span>}
            </div>
            {notes.checks.length > 0 && <div className="dz-tags">
              <span className="dz-tags-label">入场自检 · {notes.checks.filter((c) => c.done).length}/{notes.checks.length}</span>
              {notes.checks.map((c) => <span key={c.label} className={`dz-check${c.done ? ' is-done' : ''}`}>{c.done ? <Check size={11} aria-hidden="true" /> : <span className="dz-check-dot" aria-hidden="true" />}{c.label}<span className="ix-visually-hidden">{c.done ? '（已勾选）' : '（未勾选）'}</span></span>)}
            </div>}
          </section>
        </>}
      </div>

      {editing ? <QuickEdit trade={t} zen={zen} onCancel={() => setEditing(false)}
        onSaved={(updated) => { setTrade(updated); setEditing(false); setFlash('快编已保存，该行与顶部汇总已刷新'); onUpdated(updated); }} /> : <>
        {path.adds > 0 && <p className="dz-scale" role="note">
          <b>加仓拆算</b> 首仓 {path.firstQty} 手{path.firstGross !== null && <>毛利 <b className={toneClass(path.firstGross)}>{fmtMoney(path.firstGross, zen)}</b></>}；
          加仓 {path.adds} 次至 {path.maxQty} 手{path.addsGross !== null && <>，加仓部分毛利 <b className={toneClass(path.addsGross)}>{fmtMoney(path.addsGross, zen)}</b></>}。
          {path.addsGross !== null && sign(parseDec(path.addsGross) ?? { v: 0n, s: 0 }) < 0 && <span className="ix-warn-text"> 加仓拖累了结果，复盘时确认是否属于亏损加仓。</span>}
        </p>}

        {aiDraft && <TradeAIDraftCard draft={aiDraft} trade={t} zen={zen} onAdopt={adoptDraft} onDismiss={() => setAiDraft(null)} />}

        {showKline && <KlineReplayCard key={t.id} data-testid="history-kline-replay" className="dz-kline" compact trades={replayTrades} tradeId={t.id} zen={zen}
          onExcursionsUpdated={(result) => void refreshAfterBackfill(result.updated)} />}

        {bare ? <fieldset className="dz-todo" aria-label="待补全复盘">
          <span className="dz-todo-text"><b>待补全复盘</b>{missing.join(' · ')}</span>
          <span className="dz-todo-hint">Ctrl+V 可直接粘贴截图</span>
          <button type="button" className="ix-btn ix-btn-sm" onClick={() => setEditing(true)}><Pencil size={13} aria-hidden="true" />内联快编</button>
          <button type="button" className="ix-btn ix-btn-sm dz-ai-btn" disabled={drafting} onClick={() => void draftWithAI()}>
            {drafting ? <Loader2 size={13} className="ix-spin" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}AI 起草本笔</button>
        </fieldset> : <div className="dz-lower" data-legs={hasMultiLegs ? '1' : '0'} data-notes={hasNotes ? '1' : '0'} data-media={hasMedia ? '1' : '0'}>
          {hasMultiLegs && <section className="dz-tile dz-tight dz-legs" aria-labelledby={`${titleId}-legs`}>
            <h3 id={`${titleId}-legs`}>分批成交演变 · {t.executions.length} 条 <small>持仓 {['0', ...path.steps.map((s) => s.after)].join('→')}</small></h3>
            <table className="ix-table ix-table-dense dz-fills">
              <thead><tr><th scope="col">#</th><th scope="col">成交时间 ET</th><th scope="col">动作</th><th scope="col" className="ix-num">手数</th>
                <th scope="col" className="ix-num">价格</th><th scope="col" className="ix-num">手续费</th><th scope="col">持仓</th><th scope="col">备注</th></tr></thead>
              <tbody>{legsOrdered.map((e) => {
                const step = path.steps.find((s) => s.id === e.id);
                return <tr key={e.id}>
                  <td className="ix-muted">{e.sort_order + 1}</td><td>{etFull(e.executed_at)}</td>
                  <td><span className={`ix-pill ${e.action === 'BUY' ? 'ix-dir-long' : 'ix-dir-short'}`}>{e.action}</span></td>
                  <td className="ix-num">{fmtQty(e.qty)}</td><td className="ix-num">{fmtPrice(e.price, zen)}</td><td className="ix-num">{fmtMoney(e.fee, zen, false)}</td>
                  <td><span className={`dz-step${step?.opening ? ' is-add' : ' is-cut'}`}>{step ? `${step.before}→${step.after}` : '—'}</span></td>
                  <td className="ix-muted dz-wrap">{e.leg_note || '—'}</td></tr>;
              })}</tbody>
            </table>
          </section>}
          <section className="dz-notes" aria-labelledby={`${titleId}-notes`}>
            <h3 id={`${titleId}-notes`} className="ix-visually-hidden">交易心得与经验总结</h3>
            <TradeReviewNotes notesMd={t.notes_md} lessonMd={t.lesson_summary_md} zen={zen} compactEmpty onImage={(src, alt) => setNoteImage({ src, alt })}
              onSave={async (patch) => { const updated = await patchReview(t, patch); accept(updated, '交易心得与经验总结已保存'); }} />
          </section>
          {hasMedia && <section className="dz-tile dz-tight dz-media" aria-labelledby={`${titleId}-media`}>
            <h3 id={`${titleId}-media`}>多图胶片 · {t.attachments.length} 张 <span className="dz-media-hint">Ctrl+V 追加</span></h3>
            <TradeGalleryGrid attachments={t.attachments} title={`${t.symbol} ${t.trading_day} 截图`} />
          </section>}
        </div>}
      </>}
      <AttachmentLightbox items={noteImage ? [noteImage] : []} index={noteImage ? 0 : null} onIndexChange={() => undefined} onClose={() => setNoteImage(null)} title="笔记插图" />
    </article>
  );
}

function PriceRow({ label, price, r, zen, tone, rTone }: { label: string; price: Decimal | null; r: string; zen: boolean; tone?: 'neg' | 'pos' | 'ink'; rTone?: string }) {
  return <tr className={tone ? `is-${tone}` : undefined}><th scope="row">{label}</th><td className="ix-num">{fmtPrice(price, zen)}</td><td className={`ix-num ${rTone ?? ''}`}>{price ? r : '—'}</td></tr>;
}
