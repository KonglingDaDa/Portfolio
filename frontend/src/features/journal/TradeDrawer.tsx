import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowLeftRight, CalendarDays, Loader2, Save } from 'lucide-react';
import { api } from '../../contracts/api';
import { KlineReplayCard } from '../../components/charts/KlineReplayCard';
import { ReviewMetaFields } from '../../components/trade/ReviewMetaFields';
import type { ReviewMeta } from '../../components/trade/ReviewMetaFields';
import { joinTradeNotes, splitTradeNotes } from '../../components/trade/notes';
import { patchReview, reviewErrorText } from '../../components/trade/review';
import { TradeReviewNotes } from '../../components/trade/TradeReviewNotes';
import { useAppShell } from '../../components/layout/AppShellContext';
import { PrivacyEditNotice } from '../statistics/shared/PrivacyEditNotice';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import type { CloseOutcome, Grade, PlanAdherence, TradeDetail } from '../../contracts/types';
import { CloseOutcomePill, CloseOutcomeSelect } from '../../components/trade/CloseOutcomePill';
import { dayTitle, etClock, money, rText, toneClass, WEEKDAY_CN } from './format';
import { AttachmentGalleryEditor, attachmentItems, draftsOf, inputsOf, mergeDrafts, useGalleryUploads } from './JournalGallery';
import type { GalleryDraft, GalleryItem } from './JournalGallery';
import { ADHERENCE_META, COMMON_MISTAKES, describeError, GRADES, isAbort, MARKET_CYCLES } from './labels';
import { pastedImages } from './paste';
import { mergeTagOptions, usePlaybookTags } from './playbookTags';
import { ExecutionsTable, ScaleInWarning, TradeMetricsGrid } from './TradeMetrics';
import { tradeToInput } from './tradeMath';
import { CloseButton, DirectionPill, GradeSeal, Modal, Notice, StylePill } from './ui';

interface Props {
  tradeId: string;
  zen: boolean;
  onClose: () => void;
  onSaved: (trade: TradeDetail) => void;
  onOpenDay: (day: string) => void;
  onZoom: (src: string, title: string) => void;
  onGallery: (items: GalleryItem[], index: number) => void;
}

interface Draft {
  grade: Grade;
  plan_adherence: PlanAdherence;
  close_outcome: CloseOutcome;
  /** Free-form 交易心得 only; the entry checklist tail stays in trade.notes_md and is re-attached on save. */
  notes: string;
  lesson: string;
  meta: ReviewMeta;
  mistake_tags: string[];
  setup_text: string;
  market_cycle: string;
  attachments: GalleryDraft[];
}

const toDraft = (trade: TradeDetail): Draft => ({
  grade: trade.grade, plan_adherence: trade.plan_adherence, close_outcome: trade.close_outcome, notes: splitTradeNotes(trade.notes_md).notes, lesson: trade.lesson_summary_md,
  meta: { signal_bar_quality: trade.signal_bar_quality, entry_order_type: trade.entry_order_type, open_type: trade.open_type, ref_aligned: trade.ref_aligned },
  mistake_tags: [...trade.mistake_tags],
  setup_text: trade.setup_tags.join(', '), market_cycle: trade.market_cycle, attachments: draftsOf(trade.attachments),
});

const galleryKey = (drafts: readonly GalleryDraft[]) => JSON.stringify(drafts.map((d) => [d.attachment_id, d.category, d.caption.trim()]));

/**
 * Wide right-side review drawer for one trade (native modal dialog). Review-only edits use the narrow
 * PATCH (fills and attachments untouched); gallery changes use the full PUT. Both carry expected_revision,
 * and the entry checklist tail of notes_md is never part of the editable text.
 */
export function TradeDrawer({ tradeId, zen, onClose, onSaved, onOpenDay, onZoom, onGallery }: Props) {
  const titleId = useId();
  const { navigate } = useAppShell();
  const [trade, setTrade] = useState<TradeDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [customTag, setCustomTag] = useState('');
  const lifetime = useEditorLifetime();
  const playbook = usePlaybookTags();
  // New review-time screenshots default to REVIEW; the very first image is usually the entry chart.
  const uploads = useGalleryUploads(
    (added) => setDraft((current) => current ? { ...current, attachments: mergeDrafts(current.attachments, added) } : current),
    draft?.attachments.length ? 'REVIEW' : 'ENTRY',
  );

  useEffect(() => {
    const controller = new AbortController();
    api.getTrade(tradeId, controller.signal).then((result) => {
      if (!controller.signal.aborted && result.id === tradeId) { setTrade(result); setDraft(toDraft(result)); }
    }, (error: unknown) => { if (!controller.signal.aborted && !isAbort(error)) setLoadError(describeError(error, '读取交易')); });
    return () => controller.abort();
  }, [tradeId]);

  // Stable identity so typing in the drawer does not redraw the replay chart's markers and price lines.
  const replayTrades = useMemo(() => (trade ? [trade] : []), [trade]);
  const dirty = trade && draft ? JSON.stringify(toDraft(trade)) !== JSON.stringify(draft) : false;

  /**
   * After a MAE/MFE backfill: re-read the trade so metrics and its revision are current. The review draft is
   * kept as is (MAE/MFE are not draft fields), so unsaved edits survive and the next save uses the new revision.
   */
  async function refreshTrade() {
    const signal = lifetime.current;
    if (!signal || signal.aborted) return;
    try {
      const fresh = await api.getTrade(tradeId, signal);
      if (signal.aborted || fresh.id !== tradeId) return;
      setTrade(fresh);
      onSaved(fresh);
    } catch (error) {
      if (!signal.aborted && !isAbort(error)) setMessage({ tone: 'error', text: describeError(error, '刷新交易') });
    }
  }
  const patch = (next: Partial<Draft>) => setDraft((current) => current ? { ...current, ...next } : current);

  async function save() {
    const signal = lifetime.current;
    if (saving || !trade || trade.id !== tradeId || !draft || !signal || signal.aborted) return;
    setSaving(true); setMessage(null);
    try {
      const setup = draft.setup_text.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean);
      const review = {
        grade: draft.grade, plan_adherence: draft.plan_adherence,
        // An open trade can never carry a close outcome (backend rejects it with 400).
        close_outcome: trade.closed_at ? draft.close_outcome : '' as CloseOutcome, notes_md: joinTradeNotes(draft.notes, splitTradeNotes(trade.notes_md).tail),
        lesson_summary_md: draft.lesson.trim(), mistake_tags: draft.mistake_tags, setup_tags: setup, market_cycle: draft.market_cycle, ...draft.meta,
      };
      let result: TradeDetail[];
      if (galleryKey(draft.attachments) === galleryKey(draftsOf(trade.attachments))) {
        result = [await patchReview(trade, review, signal)];
      } else {
        // The ordered attachment list is authoritative; the backend mirrors its first image as the cover.
        const input = tradeToInput(trade, { ...review, attachments: inputsOf(draft.attachments) });
        delete input.screenshot_attachment_id;
        result = (await api.updateTrade(trade.id, input, signal)).trades;
      }
      if (signal.aborted) return;
      const saved = result.find((entry) => entry.id === tradeId);
      if (!saved) throw new Error('保存结果不属于当前交易。');
      setTrade(saved); setDraft(toDraft(saved)); onSaved(saved);
      setMessage({ tone: 'ok', text: '单笔复盘已保存。' });
    } catch (error) {
      if (!signal.aborted) setMessage({ tone: 'error', text: reviewErrorText(error, '保存单笔复盘') });
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  const tags = draft ? mergeTagOptions(COMMON_MISTAKES, playbook.mistakes, draft.mistake_tags) : [];
  const setupList = draft ? draft.setup_text.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean) : [];
  const toggleSetup = (tag: string) => patch({
    setup_text: (setupList.includes(tag) ? setupList.filter((entry) => entry !== tag) : [...setupList, tag]).join(', '),
  });
  const openShot = (index: number) => {
    if (!trade || !draft) return;
    onGallery(attachmentItems(draft.attachments, (i) => `${trade.symbol} · ${trade.trading_day} ${etClock(trade.opened_at)} · 第 ${i + 1} 张`), index);
  };

  return <Modal open onClose={onClose} labelledBy={titleId} className="jr-drawer">
    <div className="jr-drawer-body" onPaste={(event) => {
      if (event.defaultPrevented || !draft) return;
      const files = pastedImages(event);
      if (files.length) { event.preventDefault(); uploads.addFiles(files); }
    }}>
      <header className="jr-drawer-head">
        <div>
          <h1 id={titleId}>{trade ? <>{trade.symbol} · {dayTitle(trade.trading_day)} {etClock(trade.opened_at)}</> : '单笔复盘'}</h1>
          {trade && <div className="jr-chip-row">
            <DirectionPill direction={trade.direction} /><StylePill style={trade.trade_style} />
            <span className={`jr-big-num ${toneClass(trade.net_pnl)}`}>{money(trade.net_pnl, zen, true)}</span>
            <span className={`jr-r ${toneClass(trade.realized_r)}`}>{rText(trade.realized_r)}</span>
            <CloseOutcomePill value={trade.close_outcome} />
            <span className="jr-muted">{trade.trading_day} {WEEKDAY_CN[trade.weekday]}</span>
          </div>}
        </div>
        <CloseButton onClick={onClose} />
      </header>

      {loadError && <Notice tone="error">{loadError}</Notice>}
      {!trade && !loadError && <p className="jr-muted jr-inline"><Loader2 className="jr-spin" size={16} aria-hidden="true" />正在读取交易…</p>}

      {trade && draft && <>
        {zen && <PrivacyEditNotice className="jr-notice" />}
        <TradeMetricsGrid trade={trade} zen={zen} />
        <KlineReplayCard key={trade.id} data-testid="drawer-kline-replay" compact trades={replayTrades} tradeId={trade.id} zen={zen}
          onExcursionsUpdated={() => void refreshTrade()} />
        <ScaleInWarning trade={trade} zen={zen} />

        <section className="jr-drawer-section" aria-label="平仓结果">
          <div className="jr-field">
            <span className="jr-field-label">平仓结果</span>
            <CloseOutcomeSelect value={trade.closed_at ? draft.close_outcome : ''} onChange={(close_outcome) => patch({ close_outcome })}
              disabled={!trade.closed_at} disabledHint="平仓后可选" size="sm" data-testid="drawer-close-outcome" />
          </div>
        </section>

        <section className="jr-drawer-section" aria-label="评级与计划一致性">
          <div className="jr-form-row">
            <fieldset className="jr-fieldset">
              <legend>纪律评级</legend>
              <div className="jr-grade-picker">
                {GRADES.map((grade) => <button key={grade} type="button" aria-pressed={draft.grade === grade} onClick={() => patch({ grade })}>
                  <GradeSeal grade={grade} />{grade === 'NONE' ? '未评' : ''}
                </button>)}
              </div>
            </fieldset>
            <label className="jr-field">
              <span className="jr-field-label">计划一致性</span>
              <select value={draft.plan_adherence} onChange={(event) => patch({ plan_adherence: event.target.value as PlanAdherence })}>
                {(Object.keys(ADHERENCE_META) as PlanAdherence[]).map((key) => <option key={key} value={key}>{ADHERENCE_META[key].label}</option>)}
              </select>
            </label>
            <label className="jr-field">
              <span className="jr-field-label">市场周期</span>
              <input list="jr-cycles" value={draft.market_cycle} onChange={(event) => patch({ market_cycle: event.target.value })} />
              <datalist id="jr-cycles">{MARKET_CYCLES.map((cycle) => <option key={cycle} value={cycle} />)}</datalist>
            </label>
            <label className="jr-field jr-field-grow">
              <span className="jr-field-label">Setup 标签（逗号分隔）</span>
              <input value={draft.setup_text} onChange={(event) => patch({ setup_text: event.target.value })} placeholder="Second Entry, Wedge Bottom" />
            </label>
          </div>
          {playbook.setups.length > 0 && <div className="jr-tag-grid" role="group" aria-label="我的交易系统 · 战法标签">
            <span className="jr-field-label">我的战法</span>
            {playbook.setups.map((tag) => <button key={tag} type="button" className={`jr-tag-check jr-tag-setup${setupList.includes(tag) ? ' is-on' : ''}`}
              aria-pressed={setupList.includes(tag)} onClick={() => toggleSetup(tag)}>{tag}</button>)}
          </div>}
          <ReviewMetaFields value={draft.meta} onChange={(meta) => patch({ meta })} />
          <fieldset className="jr-fieldset">
            <legend>错误标签</legend>
            <div className="jr-tag-grid">
              {tags.map((tag) => <label key={tag} className={`jr-tag-check${draft.mistake_tags.includes(tag) ? ' is-on' : ''}`}>
                <input type="checkbox" checked={draft.mistake_tags.includes(tag)} onChange={(event) => patch({
                  mistake_tags: event.target.checked ? [...draft.mistake_tags, tag] : draft.mistake_tags.filter((entry) => entry !== tag),
                })} />{tag}
              </label>)}
              <form className="jr-inline-form" onSubmit={(event) => {
                event.preventDefault();
                const tag = customTag.trim();
                if (tag && !draft.mistake_tags.includes(tag)) patch({ mistake_tags: [...draft.mistake_tags, tag] });
                setCustomTag('');
              }}>
                <input aria-label="自定义错误标签" placeholder="自定义标签…" value={customTag} onChange={(event) => setCustomTag(event.target.value)} />
                <button type="submit" className="jr-chip-btn">添加</button>
              </form>
            </div>
          </fieldset>
        </section>

        <div className="jr-drawer-section">
          <AttachmentGalleryEditor label="交易截图" items={draft.attachments} onItemsChange={(attachments) => patch({ attachments })}
            uploads={uploads} onOpen={openShot} />
        </div>

        <section className="jr-drawer-section" aria-label="交易心得与经验总结">
          <TradeReviewNotes notesMd={trade.notes_md} lessonMd={trade.lesson_summary_md} zen={zen} onImage={(src, alt) => onZoom(src, alt)}
            value={{ notes: draft.notes, lesson: draft.lesson }} onChange={({ notes, lesson }) => patch({ notes, lesson })} />
        </section>

        <section className="jr-drawer-section">
          <h2 className="jr-field-label">成交明细</h2>
          <ExecutionsTable trade={trade} zen={zen} />
        </section>
      </>}

      <footer className="jr-drawer-foot">
        {message && <Notice tone={message.tone} onDismiss={() => setMessage(null)}>{message.text}</Notice>}
        <div className="jr-foot-actions">
          {trade && <button type="button" className="jr-btn jr-btn-ghost" onClick={() => onOpenDay(trade.trading_day)}>
            <CalendarDays size={15} aria-hidden="true" />跳至 {trade.trading_day} 深度复盘
          </button>}
          {trade && <button type="button" className="jr-btn jr-btn-ghost" disabled={dirty}
            title={dirty ? '先保存或撤销本抽屉的复盘修改，再去录入页改价格与成交腿' : '在交易录入页编辑价格、止损与分批成交腿'}
            onClick={() => navigate('entry', { workbookId: trade.workbook_id, params: { edit: trade.id } })}>
            <ArrowLeftRight size={15} aria-hidden="true" />去录入页编辑价格与成交腿
          </button>}
          <span className="jr-spacer" />
          {dirty && <span className="jr-dirty">有未保存修改</span>}
          <button type="button" className="jr-btn" onClick={onClose}>关闭</button>
          <button type="button" className="jr-btn jr-btn-primary" disabled={!dirty || saving || uploads.pending > 0} onClick={() => void save()}>
            {saving ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}保存复盘
          </button>
        </div>
      </footer>
    </div>
  </Modal>;
}
