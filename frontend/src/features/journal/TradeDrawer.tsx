import { useEffect, useId, useState } from 'react';
import { CalendarDays, ClipboardPaste, Loader2, Save, Trash2 } from 'lucide-react';
import { api, attachmentURL } from '../../contracts/api';
import { PrivacyEditNotice } from '../statistics/shared/PrivacyEditNotice';
import { useEditorLifetime } from '../statistics/shared/useEditorLifetime';
import type { Grade, PlanAdherence, TradeDetail } from '../../contracts/types';
import { dayTitle, etClock, money, rText, toneClass, WEEKDAY_CN } from './format';
import { ADHERENCE_META, COMMON_MISTAKES, describeError, GRADES, isAbort, MARKET_CYCLES } from './labels';
import { NoteEditor } from './NoteEditor';
import { pastedImage, useAttachmentUpload } from './paste';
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
}

interface Draft {
  grade: Grade;
  plan_adherence: PlanAdherence;
  notes_md: string;
  mistake_tags: string[];
  setup_text: string;
  market_cycle: string;
  screenshot_attachment_id: string | null;
}

const toDraft = (trade: TradeDetail): Draft => ({
  grade: trade.grade, plan_adherence: trade.plan_adherence, notes_md: trade.notes_md, mistake_tags: [...trade.mistake_tags],
  setup_text: trade.setup_tags.join(', '), market_cycle: trade.market_cycle, screenshot_attachment_id: trade.screenshot_attachment_id,
});

/** Wide right-side review drawer for one trade (native modal dialog). */
export function TradeDrawer({ tradeId, zen, onClose, onSaved, onOpenDay, onZoom }: Props) {
  const titleId = useId();
  const [trade, setTrade] = useState<TradeDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [customTag, setCustomTag] = useState('');
  const shot = useAttachmentUpload();
  const lifetime = useEditorLifetime();

  useEffect(() => {
    const controller = new AbortController();
    api.getTrade(tradeId, controller.signal).then((result) => {
      if (!controller.signal.aborted && result.id === tradeId) { setTrade(result); setDraft(toDraft(result)); }
    }, (error: unknown) => { if (!controller.signal.aborted && !isAbort(error)) setLoadError(describeError(error, '读取交易')); });
    return () => controller.abort();
  }, [tradeId]);

  const dirty = trade && draft ? JSON.stringify(toDraft(trade)) !== JSON.stringify(draft) : false;
  const patch = (next: Partial<Draft>) => setDraft((current) => current ? { ...current, ...next } : current);

  async function save() {
    const signal = lifetime.current;
    if (saving || !trade || trade.id !== tradeId || !draft || !signal || signal.aborted) return;
    setSaving(true); setMessage(null);
    try {
      const setup = draft.setup_text.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean);
      const input = tradeToInput(trade, {
        grade: draft.grade, plan_adherence: draft.plan_adherence, notes_md: draft.notes_md, mistake_tags: draft.mistake_tags,
        setup_tags: setup, market_cycle: draft.market_cycle,
        ...(draft.screenshot_attachment_id ? { screenshot_attachment_id: draft.screenshot_attachment_id } : {}),
      });
      if (!draft.screenshot_attachment_id) delete input.screenshot_attachment_id;
      const result = await api.updateTrade(trade.id, input);
      if (signal.aborted) return;
      const saved = result.trades.find((entry) => entry.id === tradeId);
      if (!saved) throw new Error('保存结果不属于当前交易。');
      setTrade(saved); setDraft(toDraft(saved)); onSaved(saved);
      setMessage({ tone: 'ok', text: '单笔复盘已保存。' });
    } catch (error) {
      if (!signal.aborted) setMessage({ tone: 'error', text: describeError(error, '保存单笔复盘') });
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  async function attachShot(file: File) {
    const signal = lifetime.current;
    if (!signal || signal.aborted) return;
    const attachment = await shot.upload(file);
    if (attachment && !signal.aborted) patch({ screenshot_attachment_id: attachment.id });
  }

  const tags = draft ? Array.from(new Set([...COMMON_MISTAKES, ...draft.mistake_tags])) : [];

  return <Modal open onClose={onClose} labelledBy={titleId} className="jr-drawer">
    <div className="jr-drawer-body" onPaste={(event) => {
      if (event.defaultPrevented) return;
      const file = pastedImage(event);
      if (file) { event.preventDefault(); void attachShot(file); }
    }}>
      <header className="jr-drawer-head">
        <div>
          <p className="jr-eyebrow">TRADE REVIEW · 单笔完整复盘</p>
          <h1 id={titleId}>{trade ? <>{trade.symbol} · {dayTitle(trade.trading_day)} {etClock(trade.opened_at)}</> : '单笔复盘'}</h1>
          {trade && <div className="jr-chip-row">
            <DirectionPill direction={trade.direction} /><StylePill style={trade.trade_style} />
            <span className={`jr-big-num ${toneClass(trade.net_pnl)}`}>{money(trade.net_pnl, zen, true)}</span>
            <span className={`jr-r ${toneClass(trade.realized_r)}`}>{rText(trade.realized_r)}</span>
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
        <ScaleInWarning trade={trade} zen={zen} />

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

        <section className="jr-drawer-section" aria-label="交易截图">
          <div className="jr-editor-bar">
            <h2 className="jr-field-label">交易截图</h2>
            <span className="jr-muted jr-inline"><ClipboardPaste size={14} aria-hidden="true" />在抽屉任意位置 Ctrl+V / ⌘V 粘贴截图即可替换</span>
          </div>
          {shot.error && <Notice tone="error" onDismiss={shot.clearError}>{shot.error}</Notice>}
          {draft.screenshot_attachment_id
            ? <div className="jr-shot">
              <button type="button" className="jr-shot-btn" onClick={() => onZoom(attachmentURL(draft.screenshot_attachment_id ?? ''), `${trade.symbol} · ${trade.trading_day} 交易截图`)}>
                <img src={attachmentURL(draft.screenshot_attachment_id)} alt={`${trade.symbol} 交易截图`} loading="lazy" decoding="async" />
              </button>
              <button type="button" className="jr-chip-btn" onClick={() => patch({ screenshot_attachment_id: null })}><Trash2 size={14} aria-hidden="true" />移除截图</button>
            </div>
            : <label className="jr-dropzone">
              {shot.busy ? <><Loader2 className="jr-spin" size={18} aria-hidden="true" />上传中…</> : '点击选择图片，或直接 Ctrl+V 粘贴剪贴板截图'}
              <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(event) => {
                const file = event.target.files?.[0]; event.target.value = ''; if (file) void attachShot(file);
              }} />
            </label>}
        </section>

        <section className="jr-drawer-section">
          <NoteEditor label="单笔复盘笔记" value={draft.notes_md} onChange={(notes_md) => patch({ notes_md })} rows={9} layout="split"
            onImage={(src, alt) => onZoom(src, alt)} placeholder={'## 交易心得\n\n## 经验总结\n\nCtrl+V 可直接贴图'} />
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
          <span className="jr-spacer" />
          {dirty && <span className="jr-dirty">有未保存修改</span>}
          <button type="button" className="jr-btn" onClick={onClose}>关闭</button>
          <button type="button" className="jr-btn jr-btn-primary" disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}保存复盘
          </button>
        </div>
      </footer>
    </div>
  </Modal>;
}
