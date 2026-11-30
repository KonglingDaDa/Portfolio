import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Archive, Loader2, Plus, Settings2 } from 'lucide-react';
import { api } from '../../contracts/api';
import type { Workbook, WorkbookInput, WorkbookKind } from '../../contracts/types';
import { describeError, KIND_META } from './labels';
import { CloseButton, KindBadge, Modal, Notice } from './ui';

interface Props {
  workbooks: Workbook[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onChanged: (selectId?: string) => void;
}

type EditorState = { mode: 'create' } | { mode: 'edit'; workbook: Workbook } | null;

/** Sheet tabs: one capsule per unarchived workbook, plus create / settings / archive. */
export function WorkbookBar({ workbooks, activeId, onSelect, onChanged }: Props) {
  const [editor, setEditor] = useState<EditorState>(null);
  const visible = workbooks.filter((book) => !book.is_archived);
  const active = visible.find((book) => book.id === activeId) ?? null;

  return <div className="jr-sheetbar">
    <div className="jr-sheet-tabs" role="tablist" aria-label="工作表（表格页）">
      {visible.map((book) => <button key={book.id} type="button" role="tab" aria-selected={book.id === activeId}
        className="jr-sheet-tab" onClick={() => onSelect(book.id)}
        title={book.include_in_stats ? '计入总览统计' : '不计入总览统计'}>
        <KindBadge kind={book.kind} />
        <span className="jr-sheet-name">{book.name}</span>
        {!book.include_in_stats && <span className="jr-sheet-flag">不计统计</span>}
      </button>)}
    </div>
    <div className="jr-sheet-actions">
      {active && <button type="button" className="jr-btn jr-btn-ghost" onClick={() => setEditor({ mode: 'edit', workbook: active })}>
        <Settings2 size={15} aria-hidden="true" />表格页设置
      </button>}
      <button type="button" className="jr-btn jr-btn-accent" onClick={() => setEditor({ mode: 'create' })}>
        <Plus size={15} aria-hidden="true" />新建表格页
      </button>
    </div>
    <WorkbookEditor state={editor} nextOrder={Math.max(0, ...workbooks.map((book) => book.sort_order)) + 1}
      onClose={() => setEditor(null)}
      onSaved={(book, archived) => {
        setEditor(null);
        if (archived) {
          const fallback = visible.find((entry) => entry.id !== book.id);
          onChanged(fallback?.id);
        } else onChanged(book.id);
      }} />
  </div>;
}

function WorkbookEditor({ state, nextOrder, onClose, onSaved }: {
  state: EditorState; nextOrder: number; onClose: () => void; onSaved: (book: Workbook, archived: boolean) => void;
}) {
  const titleId = useId();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<WorkbookKind>('LIVE');
  const [includeInStats, setIncludeInStats] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  useEffect(() => {
    setError(null);
    setConfirmArchive(false);
    if (state?.mode === 'edit') {
      setName(state.workbook.name); setKind(state.workbook.kind); setIncludeInStats(state.workbook.include_in_stats);
    } else if (state?.mode === 'create') {
      setName(''); setKind('LIVE'); setIncludeInStats(true);
    }
  }, [state]);

  async function save(archive: boolean) {
    if (!state) return;
    const trimmed = name.trim();
    if (!trimmed) { setError('请填写表格页名称。'); return; }
    const input: WorkbookInput = {
      name: trimmed, kind, include_in_stats: includeInStats,
      sort_order: state.mode === 'edit' ? state.workbook.sort_order : nextOrder,
      is_archived: archive,
    };
    setBusy(true); setError(null);
    try {
      const saved = state.mode === 'edit' ? await api.updateWorkbook(state.workbook.id, input) : await api.createWorkbook(input);
      onSaved(saved, archive);
    } catch (reason) {
      setError(describeError(reason, archive ? '归档表格页' : '保存表格页'));
    } finally {
      setBusy(false);
    }
  }

  const submit = (event: FormEvent) => { event.preventDefault(); void save(false); };

  return <Modal open={state !== null} onClose={onClose} labelledBy={titleId} className="jr-modal-sm">
    <form className="jr-modal-body" onSubmit={submit}>
      <header className="jr-modal-head">
        <div><p className="jr-eyebrow">WORKBOOK SHEET</p><h1 id={titleId}>{state?.mode === 'edit' ? '表格页设置' : '新建表格页'}</h1></div>
        <CloseButton onClick={onClose} />
      </header>
      <label className="jr-field">
        <span className="jr-field-label">名称</span>
        <input required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} placeholder="如：MES 实盘 2026 / 开盘区间专练" />
      </label>
      <fieldset className="jr-field">
        <legend className="jr-field-label">类型</legend>
        <div className="jr-seg">
          {(Object.keys(KIND_META) as WorkbookKind[]).map((key) => <button key={key} type="button" aria-pressed={kind === key}
            onClick={() => { setKind(key); if (key !== 'LIVE') setIncludeInStats(false); }}>
            {KIND_META[key].badge} {KIND_META[key].label}
          </button>)}
        </div>
      </fieldset>
      <label className="jr-check">
        <input type="checkbox" checked={includeInStats} onChange={(event) => setIncludeInStats(event.target.checked)} />
        <span>计入「统计总览」合并统计<small>只有 LIVE 实盘表会参与默认合并口径；专练/模拟建议不计入。</small></span>
      </label>
      {error && <Notice tone="error">{error}</Notice>}
      <footer className="jr-modal-foot">
        {state?.mode === 'edit' && (confirmArchive
          ? <button type="button" className="jr-btn jr-btn-danger" disabled={busy} onClick={() => void save(true)}><Archive size={15} aria-hidden="true" />确认归档</button>
          : <button type="button" className="jr-btn jr-btn-ghost" onClick={() => setConfirmArchive(true)}><Archive size={15} aria-hidden="true" />归档此表</button>)}
        <span className="jr-spacer" />
        <button type="button" className="jr-btn" onClick={onClose}>取消</button>
        <button type="submit" className="jr-btn jr-btn-primary" disabled={busy}>
          {busy && <Loader2 className="jr-spin" size={15} aria-hidden="true" />}{state?.mode === 'edit' ? '保存设置' : '创建'}
        </button>
      </footer>
      {confirmArchive && <p className="jr-hint" role="status">归档后该表从标签栏隐藏，交易与复盘数据保留，可在备份中恢复。</p>}
    </form>
  </Modal>;
}
