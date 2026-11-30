import { useEffect, useRef, useState } from 'react';
import { Filter, RotateCcw, Undo2, X } from 'lucide-react';
import { api } from '../../contracts/api';
import { fmtETDateTime } from '../statistics/shared/format';
import { errorText, useApi } from '../statistics/shared/hooks';
import { Empty, ErrorBanner, Loading } from '../statistics/shared/ui';

interface Props { open: boolean; onClose: () => void; onFilter: (batchId: string) => void; onRolledBack: (batchId: string) => void }

/** Native modal <dialog> styled as a side drawer: focus trap, Esc and inert background come from the platform. */
export function BatchDrawer({ open, onClose, onFilter, onRolledBack }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const batches = useApi((signal) => (open ? api.listTradeImportBatches(signal) : Promise.resolve(null)), [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  async function rollback(id: string) {
    if (armed !== id) { setArmed(id); return; }
    setArmed(null);
    try {
      const r = await api.rollbackTradeImport(id);
      setMessage(`已撤销：删除 ${r.deleted_trades} 笔交易、${r.deleted_executions} 条成交腿。`);
      onRolledBack(id);
      batches.reload();
    } catch (e) { setMessage(`撤销失败：${errorText(e)}`); }
  }

  return (
    <dialog ref={ref} className="ix-drawer" aria-labelledby="ix-drawer-title" onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ix-drawer-body">
        <header>
          <h2 id="ix-drawer-title">导入批次管理</h2>
          <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" onClick={batches.reload} aria-label="刷新"><RotateCcw size={14} aria-hidden="true" /></button>
          <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" onClick={onClose} aria-label="关闭"><X size={16} aria-hidden="true" /></button>
        </header>
        <p className="ix-quiet">撤销会删除该批次写入的全部交易与成交腿（同一事务），手工录入的交易不受影响。</p>
        {message && <p className="ix-notice" role="status">{message}</p>}
        {batches.error && <ErrorBanner message={batches.error} onRetry={batches.reload} />}
        {batches.loading && !batches.data && <Loading />}
        {batches.data?.length === 0 && <Empty title="暂无导入批次">在「交易录入 → CSV 批量导入」导入交割单后会出现在这里。</Empty>}
        <ul className="ix-batches">
          {batches.data?.map((b) => <li key={b.id}>
            <div><b title={b.filename}>{b.filename || '(未命名)'}</b>
              <small>{b.source_format} · {b.row_count} 行 · {fmtETDateTime(b.created_at)} ET</small>
              <small className="ix-quiet">{b.id}</small></div>
            <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" onClick={() => onFilter(b.id)} title="只看此批次"><Filter size={13} aria-hidden="true" />筛选</button>
            <button type="button" className={`ix-btn ix-btn-sm ix-btn-danger${armed === b.id ? ' is-armed' : ''}`} onClick={() => void rollback(b.id)}
              onBlur={() => setArmed((a) => (a === b.id ? null : a))}><Undo2 size={13} aria-hidden="true" />{armed === b.id ? '确认撤销？' : '回滚'}</button>
          </li>)}
        </ul>
      </div>
    </dialog>
  );
}
