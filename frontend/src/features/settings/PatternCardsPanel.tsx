import { useState } from 'react';
import type { ClipboardEvent, FormEvent } from 'react';
import { InfoTip } from '../../components/ui/InfoTip';
import { BookOpen, ImagePlus, Loader2, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { api, attachmentURL } from '../../contracts/api';
import type { Attachment, PatternCard, PatternCardInput } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { IMAGE_ACCEPT, isAllowedImage, pastedImage } from '../journal/paste';
import { errorText } from '../stocks/lib/format';
import { useLoader } from '../stocks/lib/hooks';
import { Empty, Modal, Notice, Skeleton } from '../stocks/ui';
import '../stocks/ai/aiAudit.css';

const blank: PatternCardInput = { title: '', category: '', summary: '', book_name: '', chapter_ref: '', print_page: '', pdf_page: '', is_book_explicit: true, attachment_id: null };

export function PatternCardsPanel() {
  const list = useLoader('pattern-cards', (signal) => api.listPatternCards(signal));
  const [editing, setEditing] = useState<PatternCard | 'new' | null>(null);
  const [deleting, setDeleting] = useState<PatternCard | null>(null);
  const [category, setCategory] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [query, setQuery] = useState('');
  const cards = list.data ?? [];
  const categories = [...new Set(cards.map((c) => c.category).filter(Boolean))].sort();
  const q = query.trim().toLowerCase();
  const shown = cards.filter((c) => (!category || c.category === category) &&
    (!q || `${c.title} ${c.summary} ${c.book_name} ${c.chapter_ref}`.toLowerCase().includes(q)));

  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2 className="st-heading">标准形态 / 原书战法卡片库<InfoTip content="复盘日志「复盘结论」引用这些卡片；区分原书明确观点与个人推论，附章节与双页码方便回查。" label="标准形态 / 原书战法卡片库说明" /></h2></div>
        <span className="pf-inline">
          <button type="button" className="ai-trigger" title="支持读书笔记或图卡截图一键拆卡" onClick={() => setExtracting(true)}><Sparkles size={14} aria-hidden="true" />从读书笔记一键拆卡</button>
          <button type="button" className="pf-btn pf-btn--primary" onClick={() => setEditing('new')}><Plus size={14} aria-hidden="true" />新建卡片</button>
        </span>
      </div>
      {cards.length > 0 && <div className="pf-filters" role="search" aria-label="筛选卡片" style={{ marginBlockEnd: '.8rem' }}>
        <label className="pf-field">分类
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">全部分类</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="pf-field">关键词
          <input type="search" value={query} placeholder="标题、要点、书名" onChange={(e) => setQuery(e.target.value)} />
        </label>
        <span className="pf-muted" style={{ marginInlineStart: 'auto' }}>{shown.length} / {cards.length} 张</span>
      </div>}
      {list.error && <Notice tone="error" title="卡片库加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={list.reload}>重试</button>}>{list.error}</Notice>}
      {!list.data && !list.error && <Skeleton />}
      {list.data && cards.length === 0 && <Empty title="还没有形态卡片">把常用的 Al Brooks 形态、原书章节与示例图整理成卡片，复盘时一键引用。</Empty>}
      {shown.length > 0 && <div className="st-cards">
        {shown.map((card) => (
          <article key={card.id} className="st-card">
            {card.attachment_id ? <img src={attachmentURL(card.attachment_id)} alt={`${card.title} 示例图`} loading="lazy" decoding="async" />
              : <div className="st-card-noimg">无示例图</div>}
            <div className="st-card-body">
              <div className="st-card-meta">
                {card.category && <span className="pf-badge pf-badge--accent">{card.category}</span>}
                <span className={`pf-badge${card.is_book_explicit ? '' : ' pf-badge--warn'}`}>{card.is_book_explicit ? '原书明确观点' : '个人推论'}</span>
              </div>
              <h3>{card.title}</h3>
              {card.summary && <p>{card.summary}</p>}
            </div>
            <div className="st-card-foot">
              <span className="pf-muted"><BookOpen size={12} aria-hidden="true" style={{ verticalAlign: '-1px' }} /> {citation(card) || '未标注出处'}</span>
              <span className="pf-inline">
                <button type="button" className="pf-icon-btn" aria-label={`编辑 ${card.title}`} onClick={() => setEditing(card)}><Pencil size={14} aria-hidden="true" /></button>
                <button type="button" className="pf-icon-btn" aria-label={`删除 ${card.title}`} onClick={() => setDeleting(card)}><Trash2 size={14} aria-hidden="true" /></button>
              </span>
            </div>
          </article>
        ))}
      </div>}
      <CardDialog key={editing === null ? 'closed' : editing === 'new' ? 'new' : editing.id} target={editing} categories={categories}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />
      <DeleteCard card={deleting} onClose={() => setDeleting(null)} onDeleted={() => { setDeleting(null); list.reload(); }} />
      <ExtractDialog key={extracting ? 'extract-open' : 'extract-closed'} open={extracting} categories={categories} onClose={() => setExtracting(false)} onSaved={list.reload} />
    </article>
  );
}

interface Draft { card: PatternCardInput; selected: boolean; saved: boolean; error: string | null }

/**
 * 「从读书笔记一键拆卡」: the model proposes structured cards; nothing is stored until the user
 * reviews, edits and explicitly saves the selected ones. Saves run one by one so a single
 * failure is reported on its card instead of aborting the batch.
 */
function ExtractDialog({ open, categories, onClose, onSaved }: { open: boolean; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState('');
  const [bookName, setBookName] = useState('');
  const [chapterRef, setChapterRef] = useState('');
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState<'extract' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [image, setImage] = useState<Attachment | null>(null);
  const [uploading, setUploading] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const zen = useAppShell().prefs.zen_mode;
  const imageBlocked = zen && image !== null;
  const selected = drafts.filter((d) => d.selected && !d.saved);

  async function attach(file: File | null | undefined) {
    if (!file) return;
    if (!isAllowedImage(file)) { setImageError('仅支持 PNG / JPEG / WebP 图片。'); return; }
    setUploading(true); setImageError(null);
    try { setImage(await api.uploadAttachment(file)); } catch (e) { setImageError(`图片上传失败：${errorText(e)}`); } finally { setUploading(false); }
  }

  function onPaste(event: ClipboardEvent<HTMLFormElement>) {
    const file = pastedImage(event);
    if (file) { event.preventDefault(); void attach(file); }
  }
  const savedCount = drafts.filter((d) => d.saved).length;

  async function extract(event: FormEvent) {
    event.preventDefault();
    if (imageBlocked) return;
    setBusy('extract'); setError(null); setWarnings([]);
    try {
      const r = await api.extractPatternCard({ text: text.trim(), ...(image ? { attachment_id: image.id } : {}), ...(bookName.trim() ? { book_name: bookName.trim() } : {}), ...(chapterRef.trim() ? { chapter_ref: chapterRef.trim() } : {}) });
      setDrafts(r.cards.map((card) => ({ card: { ...card, attachment_id: card.attachment_id ?? image?.id ?? null, book_name: card.book_name || bookName.trim(), chapter_ref: card.chapter_ref || chapterRef.trim() }, selected: true, saved: false, error: null })));
      setWarnings(r.warnings);
      if (r.cards.length === 0) setError(image ? '模型没有从这张图卡中拆出可用的形态卡，可补充几句文字批注后重试。' : '模型没有从这段笔记中拆出可用的形态卡，试着补充上下文或按章节分段粘贴。');
    } catch (e) {
      setError(errorText(e));
    } finally { setBusy(null); }
  }

  async function saveSelected() {
    setBusy('save'); setError(null);
    let ok = 0;
    for (let i = 0; i < drafts.length; i++) {
      const d = drafts[i];
      if (!d || !d.selected || d.saved) continue;
      const input = { ...d.card, title: d.card.title.trim(), category: d.card.category.trim() };
      try {
        await api.createPatternCard(input);
        ok++;
        setDrafts((list) => list.map((x, j) => (j === i ? { ...x, saved: true, error: null } : x)));
      } catch (e) {
        const message = errorText(e);
        setDrafts((list) => list.map((x, j) => (j === i ? { ...x, error: message } : x)));
      }
    }
    setBusy(null);
    if (ok > 0) onSaved();
  }

  const update = (i: number, patch: Partial<PatternCardInput>) => setDrafts((list) => list.map((d, j) => (j === i ? { ...d, card: { ...d.card, ...patch } } : d)));
  const toggle = (i: number, value: boolean) => setDrafts((list) => list.map((d, j) => (j === i ? { ...d, selected: value } : d)));

  return (
    <Modal open={open} size="lg" title="从读书笔记 / 图卡截图一键拆卡" subtitle="粘贴一段价格行为学笔记，或 Ctrl/⌘ + V 粘贴一张 K 线批注图卡，AI 拆成结构化卡片；逐张核对后再入库。" onClose={onClose}>
      <form className="pf-form" onSubmit={extract} onPaste={onPaste}>
        <div className="pf-form-grid">
          <label className="pf-field"><span>原书名 <small>可选，帮助准确引用</small></span>
            <input value={bookName} placeholder="Trading Price Action Reversals" onChange={(e) => setBookName(e.target.value)} />
          </label>
          <label className="pf-field"><span>章节 <small>可选</small></span>
            <input value={chapterRef} placeholder="Chapter 5" onChange={(e) => setChapterRef(e.target.value)} />
          </label>
          <div className="st-image-drop st-vision pf-field--wide">
            <span className="pf-section-title"><ImagePlus size={14} aria-hidden="true" />图卡截图 <small className="pf-muted">可选 · 拆出的卡片自动挂载这张原图</small></span>
            {image && <div className="st-vision-preview"><img src={attachmentURL(image.id)} alt="待识图的图卡截图" /></div>}
            <div className="pf-actions">
              <label className="pf-btn pf-btn--sm">
                {uploading ? '上传中…' : image ? '更换图片' : '选择图片'}
                <input type="file" accept={IMAGE_ACCEPT} hidden disabled={uploading} data-testid="extract-card-image-input" onChange={(e) => { void attach(e.target.files?.[0]); e.target.value = ''; }} />
              </label>
              {image && <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => setImage(null)}><X size={13} aria-hidden="true" />移除图片</button>}
              <span className="pf-muted">或在此对话框内直接粘贴截图（PNG / JPEG / WebP）</span>
            </div>
            {zen && <Notice tone="warn">当前处于隐私脱敏模式，识图拆卡需先在右上角关闭脱敏模式，或仅使用文字拆卡。</Notice>}
            {imageError && <Notice tone="error">{imageError}</Notice>}
          </div>
          <label className="pf-field pf-field--wide"><span>读书笔记 {image && <small>已挂图时可留空，或写几句补充批注</small>}</span>
            <textarea rows={7} required={!image} maxLength={20000} value={text} onChange={(e) => setText(e.target.value)}
              placeholder={'A wedge is a three-push pattern… 第三推动能衰竭，信号K收在低位…\n我的理解：开盘后的楔形更容易失败…'} />
            <small>{text.length.toLocaleString()} / 20,000 字符 · 原书观点与个人推论会被分别标注</small>
          </label>
        </div>
        <div className="pf-dialog-foot">
          <button type="submit" className="pf-btn pf-btn--primary" disabled={busy !== null || uploading || imageBlocked || (!text.trim() && !image)}
            title={imageBlocked ? '隐私脱敏模式下不会外发图片：关闭脱敏模式，或移除图片改用文字拆卡' : undefined}>
            {busy === 'extract' ? <Loader2 size={14} className="ai-spin" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}{busy === 'extract' ? '拆解中…' : drafts.length ? '重新拆解' : '开始拆卡'}
          </button>
        </div>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      {warnings.length > 0 && <Notice tone="warn" title="校对提示">{warnings.join('；')}</Notice>}
      {drafts.length > 0 && <>
        <h3 className="pf-section-title" style={{ marginBlock: '.9rem .5rem' }}>预览 {drafts.length} 张卡片{savedCount > 0 && <span className="pf-badge pf-badge--accent">已入库 {savedCount}</span>}</h3>
        <datalist id="extract-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
        <div className="st-extract-cards">
          {drafts.map((d, i) => <fieldset key={i} className={`st-extract-card${d.selected ? '' : ' is-off'}${d.saved ? ' is-saved' : ''}`} disabled={d.saved || busy !== null}>
            <div className="st-extract-head">
              <label className="pf-check"><input type="checkbox" checked={d.selected} onChange={(e) => toggle(i, e.target.checked)} />卡片 {i + 1}</label>
              {d.saved && <span className="pf-badge pf-badge--accent">已保存</span>}
              <button type="button" className={`pf-badge${d.card.is_book_explicit ? '' : ' pf-badge--warn'}`} title="点击切换"
                onClick={() => update(i, { is_book_explicit: !d.card.is_book_explicit })}>{d.card.is_book_explicit ? '原书明确观点' : '个人推论'}</button>
            </div>
            {d.card.attachment_id && <img src={attachmentURL(d.card.attachment_id)} alt={`卡片 ${i + 1} 示例图`} loading="lazy" decoding="async" />}
            <div className="pf-form pf-form-grid">
              <label className="pf-field pf-field--wide">标题
                <input required maxLength={512} value={d.card.title} onChange={(e) => update(i, { title: e.target.value })} />
              </label>
              <label className="pf-field">分类
                <input list="extract-categories" value={d.card.category} onChange={(e) => update(i, { category: e.target.value })} />
              </label>
              <label className="pf-field">原书名
                <input value={d.card.book_name} onChange={(e) => update(i, { book_name: e.target.value })} />
              </label>
              <label className="pf-field">章节
                <input value={d.card.chapter_ref} onChange={(e) => update(i, { chapter_ref: e.target.value })} />
              </label>
              <label className="pf-field">印刷页码
                <input value={d.card.print_page} inputMode="numeric" onChange={(e) => update(i, { print_page: e.target.value })} />
              </label>
              <label className="pf-field">PDF 页码
                <input value={d.card.pdf_page} inputMode="numeric" onChange={(e) => update(i, { pdf_page: e.target.value })} />
              </label>
              <label className="pf-field pf-field--wide">核心要点（Markdown）
                <textarea rows={4} value={d.card.summary} onChange={(e) => update(i, { summary: e.target.value })} />
              </label>
            </div>
            {d.error && <Notice tone="error" title="保存失败">{d.error}</Notice>}
          </fieldset>)}
        </div>
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose}>{savedCount > 0 ? '完成' : '取消'}</button>
          <button type="button" className="pf-btn pf-btn--primary" disabled={busy !== null || selected.length === 0 || selected.some((d) => !d.card.title.trim())} onClick={() => void saveSelected()}>
            {busy === 'save' ? '保存中…' : `保存选中 ${selected.length} 张入库`}
          </button>
        </div>
      </>}
    </Modal>
  );
}

function citation(c: PatternCardInput) {
  return [c.book_name && `《${c.book_name}》`, c.chapter_ref, c.print_page && `印刷 p.${c.print_page}`, c.pdf_page && `PDF p.${c.pdf_page}`].filter(Boolean).join(' · ');
}

function CardDialog({ target, categories, onClose, onSaved }: { target: PatternCard | 'new' | null; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const existing = target !== null && target !== 'new' ? target : null;
  const [form, setForm] = useState<PatternCardInput>(() => {
    if (!existing) return blank;
    const { id: _id, created_at: _created, ...input } = existing;
    return input;
  });
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<PatternCardInput>) => setForm((f) => ({ ...f, ...patch }));

  async function upload(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) { setError('仅支持图片文件'); return; }
    setUploading(true);
    setError(null);
    try {
      const saved = await api.uploadAttachment(file);
      set({ attachment_id: saved.id });
    } catch (e) {
      setError(`图片上传失败：${errorText(e)}`);
    } finally {
      setUploading(false);
    }
  }

  function onPaste(event: ClipboardEvent<HTMLFormElement>) {
    const file = [...event.clipboardData.files].find((f) => f.type.startsWith('image/'));
    if (file) {
      event.preventDefault();
      void upload(file);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const input = { ...form, title: form.title.trim(), category: form.category.trim() };
    try {
      if (existing) await api.updatePatternCard(existing.id, input);
      else await api.createPatternCard(input);
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={target !== null} size="lg" title={existing ? '编辑形态卡片' : '新建形态卡片'} subtitle="可直接 Ctrl/⌘ + V 粘贴截图作为示例图" onClose={onClose}>
      <form className="pf-form" onSubmit={submit} onPaste={onPaste}>
        <div className="pf-form-grid">
          <label className="pf-field pf-field--wide">标题
            <input required maxLength={512} value={form.title} placeholder="例如：楔形顶部反转（Wedge Top）" onChange={(e) => set({ title: e.target.value })} />
          </label>
          <label className="pf-field">分类
            <input list="pattern-categories" value={form.category} placeholder="反转 / 趋势 / 区间" onChange={(e) => set({ category: e.target.value })} />
            <datalist id="pattern-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </label>
          <label className="pf-field">原书名
            <input value={form.book_name} placeholder="Trading Price Action Reversals" onChange={(e) => set({ book_name: e.target.value })} />
          </label>
          <label className="pf-field">章节号
            <input value={form.chapter_ref} placeholder="Chapter 5" onChange={(e) => set({ chapter_ref: e.target.value })} />
          </label>
          <label className="pf-field">印刷页码
            <input value={form.print_page} inputMode="numeric" placeholder="112" onChange={(e) => set({ print_page: e.target.value })} />
          </label>
          <label className="pf-field">PDF 页码
            <input value={form.pdf_page} inputMode="numeric" placeholder="138" onChange={(e) => set({ pdf_page: e.target.value })} />
          </label>
          <label className="pf-field pf-field--wide">核心要点（Markdown）
            <textarea rows={5} value={form.summary} placeholder={'1. 三推楔形，第三推动能衰竭\n2. 信号K收盘在低位附近\n3. 目标：楔形起点 / 测量移动'} onChange={(e) => set({ summary: e.target.value })} />
          </label>
        </div>
        <label className="pf-check">
          <input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} checked={form.is_book_explicit} onChange={(e) => set({ is_book_explicit: e.target.checked })} />
          {form.is_book_explicit ? '原书明确观点' : '个人推论（非原书原话）'}
        </label>
        <div className="st-image-drop">
          <span className="pf-section-title"><ImagePlus size={14} aria-hidden="true" />形态示例图</span>
          {form.attachment_id && <img src={attachmentURL(form.attachment_id)} alt="当前示例图" />}
          <div className="pf-actions">
            <label className="pf-btn pf-btn--sm">
              {uploading ? '上传中…' : form.attachment_id ? '更换图片' : '选择图片'}
              <input type="file" accept="image/*" hidden disabled={uploading} onChange={(e) => void upload(e.target.files?.[0])} />
            </label>
            {form.attachment_id && <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => set({ attachment_id: null })}><X size={13} aria-hidden="true" />移除</button>}
            <span className="pf-muted">或在此对话框内直接粘贴截图</span>
          </div>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose}>取消</button>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={saving || uploading || !form.title.trim()}>{saving ? '保存中…' : '保存卡片'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteCard({ card, onClose, onDeleted }: { card: PatternCard | null; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    if (!card) return;
    setBusy(true);
    setError(null);
    try {
      await api.deletePatternCard(card.id);
      onDeleted();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={card !== null} title={`删除卡片「${card?.title ?? ''}」？`} onClose={() => { setError(null); onClose(); }}>
      {card && <>
        <p className="pf-muted">已被复盘日志引用的卡片会从引用中移除；示例图附件保留在本地数据目录。</p>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose}>取消</button>
          <button type="button" className="pf-btn pf-btn--danger" disabled={busy} onClick={() => void run()}>{busy ? '删除中…' : '确认删除'}</button>
        </div>
      </>}
    </Modal>
  );
}
