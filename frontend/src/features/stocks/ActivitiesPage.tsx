import { useState } from 'react';
import { ChevronLeft, ChevronRight, FileUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { api } from '../../contracts/api';
import type { ImportBatch, StockActivity, StockActivityFilter, StockActivityType } from '../../contracts/types';
import { AccountBar } from './AccountBar';
import { ActivityForm, activityLabels, activityTypes } from './ActivityForm';
import { BatchList, ImportWizard } from './ImportWizard';
import { dateTime, errorText, price, quantity, signedMoney, tone } from './lib/format';
import { useLoader, useStockAccounts, writableAccount } from './lib/hooks';
import { Empty, Modal, Notice, PageHead, Skeleton, TableRegion } from './ui';

const pageSize = 50;

export function StockActivitiesPage() {
  const { prefs } = useAppShell();
  const zen = prefs.zen_mode;
  const accounts = useStockAccounts();
  const [type, setType] = useState<StockActivityType | ''>('');
  const [symbol, setSymbol] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<StockActivity | 'new' | null>(null);
  const [deleting, setDeleting] = useState<StockActivity | null>(null);
  const [importing, setImporting] = useState(false);
  const [rollback, setRollback] = useState<ImportBatch | null>(null);
  const [flash, setFlash] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const filter: StockActivityFilter = {
    limit: pageSize, offset: page * pageSize,
    ...(accounts.selected ? { account_id: accounts.selected } : {}),
    ...(type ? { activity_type: type } : {}),
    ...(symbol.trim() ? { symbol: symbol.trim().toUpperCase() } : {}),
    ...(from ? { date_from: from } : {}),
    ...(to ? { date_to: to } : {}),
  };
  const list = useLoader(`activities:${JSON.stringify(filter)}`, (signal) => api.listStockActivities(filter, signal));
  const batches = useLoader('stock-batches', (signal) => api.listStockImportBatches(signal));
  const target = writableAccount(accounts);
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const accountName = (id: string) => accounts.accounts.find((a) => a.id === id)?.name ?? id;
  const resetPage = () => setPage(0);

  function afterWrite(text: string) {
    setFlash({ tone: 'ok', text });
    list.reload();
  }

  return (
    <section className="pf-page" aria-labelledby="page-title">
      <PageHead eyebrow="股票投资 / ACTIVITIES" title="交易数据" description="标准化股票会计流水：以券商实收实付净额核算现金，拆股按比例无损调整批次。所有持仓与收益都由这里重放计算。"
        actions={<>
          <button type="button" className="pf-btn" onClick={() => setImporting(true)} disabled={zen || !target}><FileUp size={14} aria-hidden="true" />CSV 批量导入</button>
          <button type="button" className="pf-btn pf-btn--primary" onClick={() => setEditing('new')} disabled={zen || !target}><Plus size={14} aria-hidden="true" />手工录入股票流水</button>
        </>} />
      <AccountBar />
      {zen && <Notice tone="info" title="隐私模式已开启">金额已隐藏；录入、编辑与导入需先关闭隐私模式。</Notice>}
      {accounts.loaded && !target && <Notice tone="warn" title="还没有可用的股票账户">请先点击上方「新建账户」。</Notice>}
      {flash && <Notice tone={flash.tone} action={<button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => setFlash(null)}>知道了</button>}>{flash.text}</Notice>}
      <div className="pf-card">
        <div className="pf-filters" role="search" aria-label="筛选流水">
          <label className="pf-field">活动类型
            <select value={type} onChange={(e) => { setType(e.target.value as StockActivityType | ''); resetPage(); }}>
              <option value="">全部类型</option>
              {activityTypes.map((t) => <option key={t} value={t}>{activityLabels[t]}（{t}）</option>)}
            </select>
          </label>
          <label className="pf-field">代码
            <input value={symbol} placeholder="AAPL" spellCheck={false} onChange={(e) => { setSymbol(e.target.value); resetPage(); }} />
          </label>
          <label className="pf-field">起始日期
            <input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); resetPage(); }} />
          </label>
          <label className="pf-field">结束日期
            <input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); resetPage(); }} />
          </label>
          {(type || symbol || from || to) && <button type="button" className="pf-btn pf-btn--ghost" onClick={() => { setType(''); setSymbol(''); setFrom(''); setTo(''); resetPage(); }}>清除筛选</button>}
          <span className="pf-muted" style={{ marginInlineStart: 'auto' }}>共 {total} 条</span>
        </div>
      </div>
      {list.error && <Notice tone="error" title="流水加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={list.reload}>重试</button>}>{list.error}</Notice>}
      {list.loading && !list.data && <Skeleton />}
      {list.data && list.data.activities.length === 0 && <div className="pf-card"><Empty title="没有符合条件的流水">从「入金」开始记录，再录入买入、分红与拆股。</Empty></div>}
      {list.data && list.data.activities.length > 0 && <TableRegion label="股票流水表">
        <table className="pf-table">
          <thead><tr>
            <th scope="col">时间（美东）</th>
            {!accounts.selected && <th scope="col">账户</th>}
            <th scope="col">类型</th>
            <th scope="col">代码</th>
            <th scope="col" className="num">股数 / 比例</th>
            <th scope="col" className="num">价格</th>
            <th scope="col" className="num">手续费</th>
            <th scope="col" className="num">现金净额</th>
            <th scope="col">备注</th>
            <th scope="col"><span className="pf-muted">操作</span></th>
          </tr></thead>
          <tbody>{list.data.activities.map((a) => (
            <tr key={a.id}>
              <td className="num" style={{ textAlign: 'start' }}>{dateTime(a.occurred_at)}</td>
              {!accounts.selected && <td className="pf-muted">{accountName(a.account_id)}</td>}
              <td><span className="pf-badge">{activityLabels[a.activity_type]}</span>{a.import_batch_id && <span className="pf-badge" title={`导入批次 ${a.import_batch_id}`} style={{ marginInlineStart: '.25rem' }}>CSV</span>}</td>
              <td><strong>{a.symbol ?? '—'}</strong></td>
              <td className="num">{a.activity_type === 'SPLIT' ? `×${a.split_ratio ?? '—'}` : quantity(a.qty)}</td>
              <td className="num">{price(a.price, zen)}</td>
              <td className="num">{a.activity_type === 'SPLIT' || !a.qty ? '—' : price(a.fee, zen)}</td>
              <td className={`num ${tone(a.net_amount)}`}>{a.activity_type === 'SPLIT' ? '—' : signedMoney(a.net_amount, zen)}</td>
              <td className="pf-muted" style={{ maxInlineSize: '16rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={a.notes_md}>{a.notes_md}</td>
              <td>
                <span className="pf-inline">
                  <button type="button" className="pf-icon-btn" aria-label={`编辑 ${dateTime(a.occurred_at)} ${activityLabels[a.activity_type]}`} disabled={zen} onClick={() => setEditing(a)}><Pencil size={14} aria-hidden="true" /></button>
                  <button type="button" className="pf-icon-btn" aria-label={`删除 ${dateTime(a.occurred_at)} ${activityLabels[a.activity_type]}`} onClick={() => setDeleting(a)}><Trash2 size={14} aria-hidden="true" /></button>
                </span>
              </td>
            </tr>
          ))}</tbody>
        </table>
      </TableRegion>}
      {pages > 1 && <nav className="pf-actions" aria-label="流水分页" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="pf-btn pf-btn--sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}><ChevronLeft size={14} aria-hidden="true" />上一页</button>
        <span className="pf-muted">第 {page + 1} / {pages} 页</span>
        <button type="button" className="pf-btn pf-btn--sm" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>下一页<ChevronRight size={14} aria-hidden="true" /></button>
      </nav>}
      <article className="pf-card">
        <div className="pf-card-head"><div><h2>导入批次</h2><p>按批次一键回滚整份 CSV，回滚后持仓与现金自动重放</p></div></div>
        {batches.error ? <Notice tone="error">{batches.error}</Notice> : <BatchList batches={batches.data ?? []} accounts={accounts.accounts} onRollback={setRollback} />}
      </article>

      <Modal open={editing !== null} size="lg" title={editing && editing !== 'new' ? '编辑股票流水' : '手工录入股票流水'}
        subtitle="字段随活动类型自动显隐；买卖净额自动计算并可按对账单微调" onClose={() => setEditing(null)}>
        {editing !== null && <ActivityForm key={editing === 'new' ? 'new' : editing.id} activity={editing === 'new' ? null : editing}
          accounts={accounts.accounts} defaultAccount={target?.id ?? ''} zen={zen}
          onCancel={() => setEditing(null)}
          onSaved={(saved) => { setEditing(null); afterWrite(`已${editing === 'new' ? '记入' : '更新'}：${activityLabels[saved.activity_type]} ${saved.symbol ?? ''}`); }} />}
      </Modal>
      <Modal open={importing} size="lg" title="CSV 批量导入股票流水" subtitle="预览校验通过后整批原子入账；同一文件重复导入会被识别" onClose={() => setImporting(false)}>
        {importing && <ImportWizard accounts={accounts.accounts} defaultAccount={target?.id ?? ''} zen={zen} onCommitted={() => { list.reload(); batches.reload(); }} />}
      </Modal>
      <ConfirmDelete activity={deleting} zen={zen} onClose={() => setDeleting(null)} onDone={(text) => { setDeleting(null); afterWrite(text); }} />
      <ConfirmRollback batch={rollback} onClose={() => setRollback(null)} onDone={(text) => { setRollback(null); afterWrite(text); batches.reload(); }} />
    </section>
  );
}

function ConfirmDelete({ activity, zen, onClose, onDone }: { activity: StockActivity | null; zen: boolean; onClose: () => void; onDone: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    if (!activity) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteStockActivity(activity.id);
      onDone(`已删除 ${activityLabels[activity.activity_type]} ${activity.symbol ?? ''}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={activity !== null} title="删除这条流水？" onClose={() => { setError(null); onClose(); }}>
      {activity && <>
        <p>{dateTime(activity.occurred_at)} · {activityLabels[activity.activity_type]} {activity.symbol ?? ''} · 净额 {signedMoney(activity.net_amount, zen)}</p>
        <p className="pf-muted">删除后整本账会重放校验；若会导致卖出股数超过持仓等矛盾，系统会拒绝删除。</p>
        {error && <Notice tone="error" title="无法删除">{error}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose}>保留</button>
          <button type="button" className="pf-btn pf-btn--danger" disabled={busy} onClick={() => void run()}>{busy ? '删除中…' : '确认删除'}</button>
        </div>
      </>}
    </Modal>
  );
}

function ConfirmRollback({ batch, onClose, onDone }: { batch: ImportBatch | null; onClose: () => void; onDone: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    if (!batch) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.rollbackStockImport(batch.id);
      onDone(`已回滚批次 ${batch.filename}，删除 ${result.deleted_activities} 条流水`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={batch !== null} title="回滚整个导入批次？" onClose={() => { setError(null); onClose(); }}>
      {batch && <>
        <p>{batch.filename} · {batch.row_count} 行 · 导入于 {dateTime(batch.created_at)}</p>
        <p className="pf-muted">该批次写入的全部流水将被删除，持仓与现金随之重放。</p>
        {error && <Notice tone="error" title="无法回滚">{error}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose}>取消</button>
          <button type="button" className="pf-btn pf-btn--danger" disabled={busy} onClick={() => void run()}>{busy ? '回滚中…' : '确认回滚'}</button>
        </div>
      </>}
    </Modal>
  );
}
