import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { BookOpenText, BrainCircuit, FileText, FileUp, Loader2, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { InfoTip } from '../../components/ui/InfoTip';
import { api } from '../../contracts/api';
import type { MemoryEntry, MemoryEntryInput, MemoryKind, MemorySearchResponse, MemoryStatus } from '../../contracts/types';
import { errorText } from '../stocks/lib/format';
import { useLoader } from '../stocks/lib/hooks';
import { Empty, Notice, Segmented, Skeleton } from '../stocks/ui';
import { DOCX_MAX_BYTES, docxProblem, docxTitle } from './memoryImport';
import '../stocks/ai/aiAudit.css';

const kindLabel: Record<MemoryKind, string> = { BOOK_NOTE: '原书笔记', EPISODE: '情景复盘', HABIT_TREND: '习惯画像', MACRO_EVENT: '宏观事件' };
const kinds = Object.keys(kindLabel) as MemoryKind[];
const quickQueries = ['反手', '亏损加仓', 'Second Entry', '楔形', '开盘反转'];
const PAGE = 30;

/** Retrieval mode strings come from the backend; anything mentioning vectors/RRF is the hybrid path. */
function isHybrid(mode: string) {
  return /hybrid|rrf|vector|embed|混合|向量/i.test(mode);
}

function ModeBadge({ mode }: { mode: string }) {
  const hybrid = isHybrid(mode);
  return <span className={`st-mode-badge${hybrid ? ' is-hybrid' : ''}`} title={mode || undefined}>
    <BrainCircuit size={13} aria-hidden="true" />{hybrid ? '混合向量 RRF 模式' : '中文词法+结构模式'}
  </span>;
}

/** Renders FTS snippets: <mark>/<b> spans become highlights, every other character stays literal text. */
function Snippet({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /<(mark|b)>([\s\S]*?)<\/\1>/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(<mark key={m.index}>{m[2]}</mark>);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

function splitTags(raw: string) {
  return [...new Set(raw.split(/[,，;；\s]+/).map((t) => t.trim()).filter(Boolean))];
}

export function MemoryKnowledgePanel() {
  const [revision, setRevision] = useState(0);
  const bump = () => setRevision((r) => r + 1);
  return <>
    <StatusCard revision={revision} />
    <SearchCard />
    <DocxImportCard onImported={bump} />
    <ImportCard onImported={bump} />
    <EntriesCard revision={revision} onChanged={bump} />
  </>;
}

function StatusCard({ revision }: { revision: number }) {
  const [local, setLocal] = useState<{ rev: number; status: MemoryStatus } | null>(null);
  const loaded = useLoader(`memory-status:${revision}`, (signal) => api.getMemoryStatus(signal));
  const status = local && local.rev === revision ? local.status : loaded.data;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  async function rebuild() {
    setBusy(true); setMessage(null);
    try {
      const next = await api.rebuildMemoryIndex();
      setLocal({ rev: revision, status: next });
      setMessage({ tone: 'ok', text: `索引已重建：${next.indexed_count} 条已入倒排索引${next.embedding_count ? `，${next.embedding_count} 条含向量` : ''}。` });
    } catch (e) {
      setMessage({ tone: 'error', text: `重建失败：${errorText(e)}` });
    } finally { setBusy(false); }
  }

  const count = (k: MemoryKind) => status?.counts_by_kind[k] ?? 0;
  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2 className="st-heading">知识库与长期记忆<InfoTip label="知识库说明" content="原书笔记切片、已确认的情景复盘与周期习惯画像都存在本地账本；中文二元词法索引是派生数据，可随时重建。配置 Embedding 后自动叠加语义向量 RRF 混合召回。" /></h2>
          <p>复盘诊断时按当日证据召回相似历史与原书观点；不配向量接口也能 100% 运行。</p></div>
        <button type="button" className="pf-btn" disabled={busy || !status} onClick={() => void rebuild()}>
          {busy ? <Loader2 size={14} className="ai-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}{busy ? '重建中…' : '重建索引'}
        </button>
      </div>
      {loaded.error && !status && <Notice tone="error" title="记忆状态加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={loaded.reload}>重试</button>}>{loaded.error}</Notice>}
      {!status && !loaded.error && <Skeleton />}
      {status && <>
        <div className="st-mem-band" role="group" aria-label="记忆统计">
          <div className="st-mem-stat"><span>总记忆条数</span><b>{status.entry_count}</b><small>已索引 {status.indexed_count}</small></div>
          <div className="st-mem-stat"><span>原书笔记</span><b>{count('BOOK_NOTE')}</b></div>
          <div className="st-mem-stat"><span>情景复盘</span><b>{count('EPISODE')}</b></div>
          <div className="st-mem-stat"><span>习惯画像</span><b>{count('HABIT_TREND')}</b></div>
          {count('MACRO_EVENT') > 0 && <div className="st-mem-stat"><span>宏观事件</span><b>{count('MACRO_EVENT')}</b></div>}
          <div className="st-mem-stat"><span>向量覆盖</span><b>{status.embedding_count}</b><small>{status.embedding_model || '未配置 Embedding'}</small></div>
        </div>
        <div className="st-mem-mode">
          <span className="pf-muted">当前召回模式</span><ModeBadge mode={status.retrieval_mode} />
          {!status.index_ready && <span className="pf-badge pf-badge--warn">索引未就绪 · 建议重建</span>}
          {status.embedding_count > 0 && status.embedding_count < status.entry_count && <span className="pf-badge pf-badge--warn">{status.entry_count - status.embedding_count} 条缺向量</span>}
        </div>
      </>}
      {message && <div style={{ marginBlockStart: '.7rem' }}><Notice tone={message.tone}>{message.text}</Notice></div>}
    </article>
  );
}

function SearchCard() {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<MemoryKind | ''>('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ q: string; data: MemorySearchResponse } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(query: string) {
    const text = query.trim();
    if (!text) return;
    setQ(text); setBusy(true); setError(null);
    try {
      const data = await api.searchMemory({ q: text, limit: 12, ...(kind ? { kind } : {}) });
      setResult({ q: text, data });
    } catch (e) {
      setResult(null); setError(errorText(e));
    } finally { setBusy(false); }
  }

  return (
    <article className="pf-card">
      <div className="pf-card-head"><div><h2 className="st-heading"><Search size={16} aria-hidden="true" />混合检索测试<InfoTip label="检索测试说明" content="与复盘诊断走同一条召回管线：中文词法 + 结构匹配，配置向量后叠加 RRF；若启用 Jev 则再做相关性重排与去噪。" /></h2>
        <p>输入关键词，实时查看会被 AI 复盘召回的片段与得分。</p></div></div>
      <form className="pf-filters st-search-row" role="search" onSubmit={(e) => { e.preventDefault(); void run(q); }}>
        <label className="pf-field">关键词
          <input type="search" value={q} placeholder="反手 / 亏损加仓 / Second Entry" onChange={(e) => setQ(e.target.value)} />
        </label>
        <label className="pf-field">类别
          <select value={kind} onChange={(e) => setKind(e.target.value as MemoryKind | '')}>
            <option value="">全部类别</option>
            {kinds.map((k) => <option key={k} value={k}>{kindLabel[k]}</option>)}
          </select>
        </label>
        <button type="submit" className="pf-btn pf-btn--primary" disabled={busy || !q.trim()}>
          {busy ? <Loader2 size={14} className="ai-spin" aria-hidden="true" /> : <Search size={14} aria-hidden="true" />}检索
        </button>
      </form>
      <div className="st-quick-q" style={{ marginBlockStart: '.55rem' }}>
        <span className="pf-muted">试试：</span>
        {quickQueries.map((s) => <button key={s} type="button" className="st-pill" disabled={busy} onClick={() => void run(s)}>{s}</button>)}
      </div>
      {error && <div style={{ marginBlockStart: '.7rem' }}><Notice tone="error" title="检索失败">{error}</Notice></div>}
      {result && <>
        <div className="st-mem-mode">
          <span className="pf-muted">「{result.q}」命中 {result.data.hits.length} 条</span>
          <ModeBadge mode={result.data.retrieval_mode} />
          {result.data.jev_used ? <span className="pf-badge pf-badge--accent">已经 Jev 重排</span>
            : <span className="pf-badge" title={result.data.jev_degraded_reason || undefined}>未经 Jev{result.data.jev_degraded_reason ? ` · ${result.data.jev_degraded_reason}` : ''}</span>}
        </div>
        {result.data.hits.length === 0 ? <Empty title="没有命中">换个说法，或先在下方导入原书笔记。</Empty> : <ol className="st-hits">
          {result.data.hits.map((h, i) => <li key={`${h.entry.id}-${i}`} className="st-hit">
            <div className="st-hit-head">
              <b>{h.entry.title || '(无标题)'}</b>
              <span className="pf-badge pf-badge--accent">{kindLabel[h.entry.kind] ?? h.entry.kind}</span>
              <span className="st-hit-score" title="融合得分">score {Number.isFinite(Number(h.score)) ? Number(h.score).toFixed(4) : h.score}</span>
            </div>
            <p><Snippet text={h.snippet || h.entry.content_md.slice(0, 240)} /></p>
            <EntryMeta entry={h.entry} />
          </li>)}
        </ol>}
      </>}
    </article>
  );
}

function EntryMeta({ entry }: { entry: MemoryEntry }) {
  return (
    <div className="st-mem-meta">
      {entry.trading_day && <span>{entry.trading_day}</span>}
      {entry.symbol && <code>{entry.symbol}</code>}
      {entry.tags.slice(0, 6).map((t) => <span key={t} className="pf-badge">{t}</span>)}
      {entry.embedding_model && <span title={`${entry.embedding_dims} 维`}>向量 · {entry.embedding_model}</span>}
    </div>
  );
}

type ImportMessage = { tone: 'ok' | 'error' | 'warn'; text: string };

/** Streaming text-only .docx import: embedded images are skipped, headings and tables become idempotent chunks. */
function DocxImportCard({ onImported }: { onImported: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<ImportMessage | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState('');

  function pick(next: File | undefined) {
    setMessage(null);
    if (!next) return;
    const problem = docxProblem(next);
    if (problem) { setFile(null); setMessage({ tone: 'error', text: problem }); return; }
    setFile(next);
    setTitle(docxTitle(next.name));
  }

  async function importDocx(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    setBusy(true); setMessage(null);
    try {
      const r = await api.importMemoryDocx(file, { title: title.trim(), tags: splitTags(tags) });
      setMessage({ tone: r.imported > 0 ? 'ok' : 'warn', text: `《${title.trim() || docxTitle(file.name)}》已导入 ${r.imported} 个章节切片${r.skipped ? `，跳过 ${r.skipped} 个（重复或为空）` : ''}。` });
      if (r.imported > 0) { setFile(null); setTitle(''); onImported(); }
    } catch (e) {
      setMessage({ tone: 'error', text: `导入失败：${errorText(e)}` });
    } finally { setBusy(false); }
  }

  return (
    <article className="pf-card">
      <div className="pf-card-head"><div><h2 className="st-heading"><FileText size={16} aria-hidden="true" />导入 .docx 文档 / 读书笔记</h2>
        <p>自动跳过文档内插图，只提取章节标题、正文与表格切片入库，备份包不会变大。按内容去重，重复导入只会跳过。单个文件上限 {DOCX_MAX_BYTES / 1024 / 1024} MB。</p></div></div>
      <form className="st-docx-form" onSubmit={importDocx}>
        <label className="pf-field">选择文件
          <input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" data-testid="import-docx-input" disabled={busy}
            onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          {file && <small className="st-file-meta">{file.name} · {(file.size / 1024 / 1024).toFixed(1)} MB</small>}
        </label>
        <label className="pf-field">文档标题
          <input value={title} maxLength={512} placeholder="选择文件后自动填入文件名" onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="pf-field"><span>标签 <small>逗号分隔，可选</small></span>
          <input value={tags} placeholder="读书笔记, 交易规则" onChange={(e) => setTags(e.target.value)} />
        </label>
        <button type="submit" className="pf-btn pf-btn--primary" data-testid="import-docx-submit" disabled={busy || !file || !title.trim()}>
          {busy ? <Loader2 size={14} className="ai-spin" aria-hidden="true" /> : <FileUp size={14} aria-hidden="true" />}{busy ? '上传并切片中…' : '导入文档'}
        </button>
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
      </form>
    </article>
  );
}

function ImportCard({ onImported }: { onImported: () => void }) {
  const [title, setTitle] = useState('');
  const [markdown, setMarkdown] = useState('');
  const [tags, setTags] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) { setMessage({ tone: 'error', text: '单个 Markdown 文件请控制在 4 MB 内，可按章节拆分导入。' }); return; }
    setMarkdown(await file.text());
    if (!title.trim()) setTitle(file.name.replace(/\.(md|markdown|txt)$/i, ''));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setMessage(null);
    try {
      const r = await api.importMemoryMarkdown({ title: title.trim(), markdown, tags: splitTags(tags) });
      setMessage({ tone: r.imported > 0 ? 'ok' : 'warn', text: `已导入 ${r.imported} 个切片${r.skipped ? `，跳过 ${r.skipped} 个（重复或为空）` : ''}。` });
      if (r.imported > 0) { setMarkdown(''); onImported(); }
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally { setBusy(false); }
  }

  return (
    <article className="pf-card">
      <details className="st-fold">
        <summary><FileUp size={15} aria-hidden="true" />批量导入原书 / 读书笔记 Markdown <em>按标题层级自动切片，内容去重</em></summary>
        <form className="pf-form" onSubmit={submit}>
          <div className="pf-form-grid st-ai-grid">
            <label className="pf-field">书名 / 合集标题
              <input required maxLength={512} value={title} placeholder="Trading Price Action Reversals" onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="pf-field"><span>标签 <small>逗号分隔</small></span>
              <input value={tags} placeholder="Al Brooks, 反转" onChange={(e) => setTags(e.target.value)} />
            </label>
            <label className="pf-field">从文件读取
              <input type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            <label className="pf-field pf-field--wide">Markdown 正文
              <textarea rows={8} value={markdown} spellCheck={false} placeholder={'## Chapter 5 Wedges\n三推楔形……\n\n## Chapter 6 Double Tops\n……'} onChange={(e) => setMarkdown(e.target.value)} />
              <small>{markdown ? `${markdown.length.toLocaleString()} 字符` : '粘贴或选择文件；建议用 ##/### 标题分章，便于检索命中后定位出处。'}</small>
            </label>
          </div>
          {message && <Notice tone={message.tone}>{message.text}</Notice>}
          <div className="pf-dialog-foot">
            <button type="submit" className="pf-btn pf-btn--primary" disabled={busy || !title.trim() || !markdown.trim()}>
              {busy ? <Loader2 size={14} className="ai-spin" aria-hidden="true" /> : <BookOpenText size={14} aria-hidden="true" />}{busy ? '导入中…' : '导入知识库'}
            </button>
          </div>
        </form>
      </details>
    </article>
  );
}

const blankEntry = { kind: 'BOOK_NOTE' as MemoryKind, title: '', content: '', tags: '', symbol: '', day: '' };

function EntriesCard({ revision, onChanged }: { revision: number; onChanged: () => void }) {
  const [kind, setKind] = useState<MemoryKind | ''>('');
  const [limit, setLimit] = useState(PAGE);
  const list = useLoader(`memory-entries:${kind}:${limit}:${revision}`, (signal) => api.listMemoryEntries({ limit, ...(kind ? { kind } : {}) }, signal));
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(blankEntry);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const entries = list.data ?? [];

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setMessage(null);
    const input: MemoryEntryInput = { kind: form.kind, title: form.title.trim(), content_md: form.content.trim(), tags: splitTags(form.tags),
      ...(form.symbol.trim() ? { symbol: form.symbol.trim().toUpperCase() } : {}), ...(form.day ? { trading_day: form.day } : {}) };
    try {
      await api.createMemoryEntry(input);
      setForm(blankEntry); setCreating(false);
      setMessage({ tone: 'ok', text: '记忆条目已保存并加入索引。' });
      onChanged();
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally { setBusy(false); }
  }

  async function remove(entry: MemoryEntry) {
    if (armed !== entry.id) { setArmed(entry.id); return; }
    setArmed(null); setDeleting(entry.id); setMessage(null);
    try {
      await api.deleteMemoryEntry(entry.id);
      setMessage({ tone: 'ok', text: `已删除「${entry.title || entry.id}」。` });
      onChanged();
    } catch (e) {
      setMessage({ tone: 'error', text: `删除失败：${errorText(e)}` });
    } finally { setDeleting(null); }
  }

  const set = (patch: Partial<typeof blankEntry>) => setForm((f) => ({ ...f, ...patch }));
  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2 className="st-heading">记忆条目</h2><p>按类别浏览、手动补充或删除；情景复盘与习惯画像通常由复盘日志确认后自动写入。</p></div>
        <button type="button" className="pf-btn pf-btn--primary" aria-expanded={creating} onClick={() => setCreating((v) => !v)}><Plus size={14} aria-hidden="true" />新建条目</button>
      </div>
      <Segmented<MemoryKind | ''> label="按类别筛选" size="sm" value={kind} onChange={(k) => { setKind(k); setLimit(PAGE); }}
        options={[{ value: '', label: '全部' }, ...kinds.map((k) => ({ value: k, label: kindLabel[k] }))]} />
      {creating && <form className="pf-form st-inline-form" onSubmit={create} style={{ marginBlockStart: '.8rem' }}>
        <div className="pf-form-grid st-ai-grid" style={{ inlineSize: '100%' }}>
          <label className="pf-field">类别
            <select value={form.kind} onChange={(e) => set({ kind: e.target.value as MemoryKind })}>
              {kinds.map((k) => <option key={k} value={k}>{kindLabel[k]}</option>)}
            </select>
          </label>
          <label className="pf-field">标题
            <input required maxLength={512} value={form.title} placeholder="例如：亏损加仓后的连锁反应" onChange={(e) => set({ title: e.target.value })} />
          </label>
          <label className="pf-field"><span>标签 <small>逗号分隔</small></span>
            <input value={form.tags} placeholder="Added to Loser, 纪律" onChange={(e) => set({ tags: e.target.value })} />
          </label>
          <label className="pf-field"><span>品种 <small>可选</small></span>
            <input value={form.symbol} placeholder="MES" onChange={(e) => set({ symbol: e.target.value })} />
          </label>
          <label className="pf-field"><span>交易日 <small>可选</small></span>
            <input type="date" value={form.day} onChange={(e) => set({ day: e.target.value })} />
          </label>
          <label className="pf-field pf-field--wide">内容（Markdown）
            <textarea rows={5} required value={form.content} onChange={(e) => set({ content: e.target.value })} />
          </label>
        </div>
        <div className="pf-dialog-foot" style={{ inlineSize: '100%' }}>
          <button type="button" className="pf-btn pf-btn--ghost" onClick={() => setCreating(false)}>取消</button>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={busy || !form.title.trim() || !form.content.trim()}>{busy ? '保存中…' : '保存条目'}</button>
        </div>
      </form>}
      {message && <div style={{ marginBlockStart: '.7rem' }}><Notice tone={message.tone}>{message.text}</Notice></div>}
      {list.error && <Notice tone="error" title="条目加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={list.reload}>重试</button>}>{list.error}</Notice>}
      {!list.data && !list.error && <Skeleton />}
      {list.data && entries.length === 0 && <Empty title={kind ? `暂无${kindLabel[kind]}` : '知识库还是空的'}>先导入一本读书笔记，或在复盘日志里确认一条情景复盘。</Empty>}
      {entries.length > 0 && <ul className="st-mem-list" style={{ marginBlockStart: '.6rem' }}>
        {entries.map((e) => <li key={e.id}>
          <div className="st-mem-item">
            <h3><span className="pf-badge pf-badge--accent">{kindLabel[e.kind] ?? e.kind}</span> {e.title || '(无标题)'}</h3>
            {e.content_md && <p>{e.content_md}</p>}
            <EntryMeta entry={e} />
          </div>
          <button type="button" className={`pf-btn pf-btn--sm pf-btn--danger${armed === e.id ? ' is-armed' : ''}`} disabled={deleting === e.id}
            onBlur={() => setArmed((a) => (a === e.id ? null : a))} onClick={() => void remove(e)}>
            <Trash2 size={13} aria-hidden="true" />{deleting === e.id ? '删除中…' : armed === e.id ? '确认删除？' : '删除'}
          </button>
        </li>)}
      </ul>}
      {entries.length >= limit && <div className="pf-dialog-foot"><button type="button" className="pf-btn pf-btn--sm" disabled={list.loading} onClick={() => setLimit((n) => n + PAGE)}>{list.loading ? '加载中…' : '加载更多'}</button></div>}
    </article>
  );
}
