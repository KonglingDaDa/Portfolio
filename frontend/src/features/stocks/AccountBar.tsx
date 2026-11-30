import { useState } from 'react';
import type { FormEvent } from 'react';
import { Pencil, Plus, RefreshCw } from 'lucide-react';
import { api } from '../../contracts/api';
import type { StockAccount } from '../../contracts/types';
import { errorText } from './lib/format';
import { reloadStockAccounts, selectStockAccount, useStockAccounts } from './lib/hooks';
import { Modal, Notice } from './ui';

/** Shared account picker for the four stock pages. `''` merges every unarchived account. */
export function AccountBar({ allowAll = true }: { allowAll?: boolean }) {
  const state = useStockAccounts();
  const [editing, setEditing] = useState<StockAccount | 'new' | null>(null);
  const current = state.accounts.find((a) => a.id === state.selected);
  return (
    <div className="pf-account-bar">
      <label htmlFor="stock-account">股票账户</label>
      <select id="stock-account" value={state.selected} onChange={(e) => selectStockAccount(e.target.value)} disabled={!state.loaded}>
        {allowAll && <option value="">全部账户（合并未归档）</option>}
        {state.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.is_archived ? '（已归档）' : ''}</option>)}
      </select>
      <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => setEditing('new')}>
        <Plus size={14} aria-hidden="true" />新建账户
      </button>
      {current && <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => setEditing(current)}>
        <Pencil size={13} aria-hidden="true" />编辑
      </button>}
      {state.error && <>
        <span className="is-warn pf-muted" role="status">{state.error}</span>
        <button type="button" className="pf-btn pf-btn--sm" onClick={reloadStockAccounts}><RefreshCw size={13} aria-hidden="true" />重试</button>
      </>}
      <AccountDialog key={editing === null ? 'closed' : editing === 'new' ? 'new' : editing.id} target={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function AccountDialog({ target, onClose }: { target: StockAccount | 'new' | null; onClose: () => void }) {
  const existing = target !== null && target !== 'new' ? target : null;
  const [name, setName] = useState(existing?.name ?? '');
  const [archived, setArchived] = useState(existing?.is_archived ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const input = { name: name.trim(), currency: 'USD', is_archived: archived };
      const saved = existing ? await api.updateStockAccount(existing.id, input) : await api.createStockAccount(input);
      reloadStockAccounts();
      if (!existing) selectStockAccount(saved.id);
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={target !== null} title={existing ? '编辑股票账户' : '新建股票账户'} subtitle="美股账本统一以 USD 计价" onClose={onClose}>
      <form className="pf-form" onSubmit={submit}>
        <label className="pf-field">账户名称
          <input required maxLength={512} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：盈透主账户" />
        </label>
        {existing && <label className="pf-check">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
          归档账户（停止录入新流水，历史仍可查看）
        </label>}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose}>取消</button>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={saving || name.trim() === ''}>{saving ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>
  );
}
