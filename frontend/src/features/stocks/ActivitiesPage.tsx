import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { ChevronLeft, ChevronRight, Copy, FileUp, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { InfoTip } from '../../components/ui/InfoTip';
import { api } from '../../contracts/api';
import type { StockAccount, StockActivity, StockActivityFilter, StockActivityPage, StockActivityType } from '../../contracts/types';
import { Markdown } from '../journal/Markdown';
import { ActivityEditor } from './ActivityEditor';
import { BatchList, ImportWizard } from './ImportWizard';
import { StockCommandBar } from './StockCommandBar';
import { activityLabels, activityTypes, presetFromActivity } from './useActivityDraft';
import { add, sum } from './lib/decimal';
import { compactMoney, dateTime, errorText, money, price, price2, quantity, signedMoney, tone } from './lib/format';
import { bumpStockRevision, selectStockAccount, useLoader, useStockAccounts, useStockRevision, writableAccount } from './lib/hooks';
import { useStockRange } from './lib/range';
import { Empty, Notice, Reveal, Skeleton, TableRegion } from './ui';

const pageSize = 50;

const groups = [
  { id: 'all', label: '全部', types: [] as StockActivityType[] },
  { id: 'buy', label: '买入', types: ['BUY', 'DRIP'] as StockActivityType[] },
  { id: 'sell', label: '卖出', types: ['SELL'] as StockActivityType[] },
  { id: 'dividend', label: '股息·DRIP', types: ['DIVIDEND', 'DRIP'] as StockActivityType[] },
  { id: 'cash', label: '出入金', types: ['DEPOSIT', 'WITHDRAWAL'] as StockActivityType[] },
  { id: 'interest', label: '利息', types: ['INTEREST'] as StockActivityType[] },
  { id: 'other', label: '拆股·税费', types: ['SPLIT', 'FEE', 'TAX'] as StockActivityType[] },
] as const;
type GroupID = typeof groups[number]['id'];

type RowMode = 'view' | 'edit' | 'copy' | 'delete';

export function StockActivitiesPage() {
  const { prefs, search, updateSearchParams } = useAppShell();
  const zen = prefs.zen_mode;
  const accounts = useStockAccounts();
  const rev = useStockRevision();
  const { range, filter: rangeFilter, setRange } = useStockRange();
  const [group, setGroup] = useState<GroupID>('all');
  const [symbol, setSymbol] = useState('');
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [entryOpen, setEntryOpen] = useState(false);
  const [entryDraft, setEntryDraft] = useState<{ type: StockActivityType; revision: number }>({ type: 'BUY', revision: 0 });
  const [importOpen, setImportOpen] = useState(false);
  const [rows, setRows] = useState<Map<string, RowMode>>(new Map());
  const [flash, setFlash] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [pulse, setPulse] = useState<string | null>(null);
  const params = new URLSearchParams(search);
  const focusId = params.get('focus');
  const entryParam = params.get('entry');
  const entryTypeParam = params.get('entry_type');

  useEffect(() => {
    const timer = window.setTimeout(() => setQ(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (entryParam !== 'new') return;
    const type = activityTypes.find((candidate) => candidate === entryTypeParam) ?? 'BUY';
    setEntryDraft((prev) => ({ type, revision: prev.revision + 1 }));
    setEntryOpen(true);
    updateSearchParams({ entry: null, entry_type: null });
  }, [entryParam, entryTypeParam, updateSearchParams]);

  const types = groups.find((g) => g.id === group)?.types ?? [];
  const base: StockActivityFilter = {
    ...(accounts.selected ? { account_id: accounts.selected } : {}),
    ...rangeFilter,
    ...(symbol ? { symbol } : {}),
    ...(q ? { q } : {}),
    ...(types.length ? { activity_types: types.join(',') } : {}),
  };
  // The page number belongs to one filter set (account, range, type, symbol, search): any change of
  // the filters starts again at page 1 (render-time reset, so the old page is never fetched).
  const baseKey = JSON.stringify(base);
  const [paging, setPaging] = useState({ key: baseKey, page: 0 });
  if (paging.key !== baseKey) setPaging({ key: baseKey, page: 0 });
  const page = paging.key === baseKey ? paging.page : 0;
  const setPage = (next: number) => setPaging({ key: baseKey, page: next });
  const filter: StockActivityFilter = { ...base, limit: pageSize, offset: page * pageSize };
  const list = useLoader(`acts:${JSON.stringify(filter)}:${rev}`, (signal) => api.listStockActivities(filter, signal));
  const batches = useLoader(`stock-batches:${rev}`, (signal) => api.listStockImportBatches(signal));
  const target = writableAccount(accounts);
  const listStale = Boolean(list.stale);
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const merged = !accounts.selected;
  const accountName = (id: string) => accounts.accounts.find((a) => a.id === id)?.name ?? id;
  // Deleting the last row of the last page (or any shrink of the result) must not strand the user
  // on an empty page past the end: step back to the last page that still has rows.
  const overflow = !list.loading && list.data !== null && page > 0 && page * pageSize >= total;
  useEffect(() => {
    if (overflow) setPaging({ key: baseKey, page: Math.max(0, Math.ceil(total / pageSize) - 1) });
  }, [overflow, baseKey, total]);

  // ?focus=<activity_id>: locate the row under the current filters, widening them if needed.
  const locate = useLoader(focusId ? `locate:${focusId}:${baseKey}:${rev}` : 'locate:none', (signal) => focusId
    ? api.listStockActivities({ ...base, limit: 0 }, signal) : Promise.resolve(null));
  useEffect(() => {
    if (!focusId || locate.loading || !locate.data) return;
    const index = locate.data.activities.findIndex((a) => a.id === focusId);
    if (index < 0) {
      if (group !== 'all' || symbol || q) { setGroup('all'); setSymbol(''); setQuery(''); setQ(''); return; }
      if (range.preset !== 'ALL') { setRange(null); return; }
      if (accounts.selected) { selectStockAccount(''); return; }
      updateSearchParams({ focus: null });
      setFlash({ tone: 'error', text: '没有找到要定位的流水，可能已被删除。' });
      return;
    }
    setPage(Math.floor(index / pageSize));
    setRows(new Map([[focusId, 'view']]));
    setPulse(focusId);
    updateSearchParams({ focus: null });
    window.setTimeout(() => setPulse(null), 900);
    window.setTimeout(() => document.getElementById(`act-${focusId}`)?.scrollIntoView({ block: 'center' }), 60);
  }, [focusId, locate.data, locate.loading]);

  function setMode(id: string, mode: RowMode | null) {
    setRows((prev) => {
      const next = new Map(prev);
      if (mode) next.set(id, mode); else next.delete(id);
      return next;
    });
  }

  return (
    <section className="pf-page pf-stocks" aria-labelledby="page-title">
      <header className="pf-head">
        <h1 id="page-title">交易数据 <InfoTip label="交易数据说明" content="标准化股票会计流水：以券商实收实付净额核算现金，拆股按比例无损调整批次。录入、编辑、导入都在行内完成，提交前先预演对现金、股数与 FIFO 的影响。" /></h1>
        <div className="pf-actions">
          <button type="button" className="pf-btn" aria-expanded={importOpen} aria-controls="pf-import-panel" onClick={() => setImportOpen((v) => !v)} disabled={zen || !target}>
            <FileUp size={14} aria-hidden="true" />导入 CSV</button>
          <button type="button" className="pf-btn pf-btn--primary" aria-expanded={entryOpen} aria-controls="pf-entry-panel" onClick={() => { if (!entryOpen) setEntryDraft((prev) => ({ type: 'BUY', revision: prev.revision + 1 })); setEntryOpen((v) => !v); }} disabled={zen || !target}>
            <Plus size={14} aria-hidden="true" />记一笔</button>
        </div>
      </header>
      <StockCommandBar />
      {zen && <Notice tone="info" title="隐私模式已开启">金额已隐藏；录入、编辑与导入需先关闭隐私模式。</Notice>}
      {accounts.loaded && !target && <Notice tone="warn" title="还没有可用的股票账户">请先到「设置与数据中心 → 股票组合」新建账户。</Notice>}
      {flash && <Notice tone={flash.tone} action={<button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => setFlash(null)}>知道了</button>}>{flash.text}</Notice>}
      <Reveal open={entryOpen && target !== undefined} id="pf-entry-panel">
        {target && <ActivityEditor key={entryDraft.revision} activity={null} preset={{ type: entryDraft.type }} accounts={accounts.accounts} defaultAccount={target.id} zen={zen} variant="bar" regionLabel="录入新流水"
          onSaved={(saved) => { setFlash({ tone: 'ok', text: `已记入 ${activityLabels[saved.activity_type]} ${saved.symbol ?? ''}` }); setEntryOpen(false); }}
          onCancel={() => setEntryOpen(false)} />}
      </Reveal>
      <Reveal open={importOpen && target !== undefined} id="pf-import-panel">
        {target && (zen ? <Notice tone="info">隐私模式下不显示导入内容。</Notice>
          : <ImportWizard accounts={accounts.accounts} defaultAccount={target.id} zen={zen} onClose={() => setImportOpen(false)} />)}
      </Reveal>
      <CashBand data={list.data} zen={zen} active={group} onPick={setGroup} loading={list.loading} stale={listStale} />
      <div className="pf-card pf-ledger-card">
        <div className="pf-toolbar pf-toolbar--wrap" role="search" aria-label="筛选流水">
          <div className="pf-seg pf-seg--sm" role="group" aria-label="类型分组">
            {groups.map((g) => {
              const count = g.types.length === 0 ? sumCounts(list.data, null) : sumCounts(list.data, g.types);
              return <button key={g.id} type="button" aria-pressed={group === g.id} onClick={() => setGroup(group === g.id ? 'all' : g.id)}>{g.label} <span className="pf-count">{count}</span></button>;
            })}
          </div>
          <label className="pf-search"><Search size={14} aria-hidden="true" />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="备注 / 代码" aria-label="搜索流水备注或代码" />
          </label>
          <span className="pf-toolbar-spacer" />
          <span className="pf-muted">共 {total} 条 · {range.label}</span>
        </div>
        {(list.data?.symbol_counts.length ?? 0) > 0 && <div className={`pf-symchips${listStale ? ' pf-stale' : ''}`} role="group" aria-label="标的快筛" aria-busy={listStale} inert={listStale}>
          {list.data?.symbol_counts.map((s) => <button key={s.symbol} type="button" className="pf-chip" aria-pressed={symbol === s.symbol}
            onClick={() => setSymbol(symbol === s.symbol ? '' : s.symbol)}>{s.symbol} <span className="pf-count">{s.count}</span></button>)}
        </div>}
        {list.error && <Notice tone="error" title="流水加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={list.reload}>重试</button>}>{list.error}</Notice>}
        {list.loading && !list.data && <Skeleton />}
        {list.data && list.data.activities.length === 0 && <Empty title="没有符合条件的流水">从「入金」开始记录，再录入买入、分红与拆股。</Empty>}
        {list.data && list.data.activities.length > 0 && <div className={listStale ? 'pf-stale' : undefined} aria-busy={listStale} inert={listStale}>
          <LedgerTable items={list.data.activities} zen={zen} merged={merged} accountName={accountName}
            rows={rows} setMode={setMode} pulse={pulse} accounts={accounts.accounts} defaultAccount={target?.id ?? ''}
            onFlash={(text, ok = true) => setFlash({ tone: ok ? 'ok' : 'error', text })} />
        </div>}
        {pages > 1 && <nav className={`pf-pager${listStale ? ' pf-stale' : ''}`} aria-label="流水分页" aria-busy={listStale} inert={listStale}>
          <button type="button" className="pf-btn pf-btn--sm" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={14} aria-hidden="true" />上一页</button>
          <span className="pf-muted">第 {page + 1} / {pages} 页 · 每页 {pageSize} 条</span>
          <button type="button" className="pf-btn pf-btn--sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>下一页<ChevronRight size={14} aria-hidden="true" /></button>
        </nav>}
      </div>
      <article className="pf-card">
        <div className="pf-card-head"><h2>导入批次 <InfoTip label="导入批次说明" content="按批次一键回滚整份 CSV，持仓与现金自动重放。" /></h2><span className="pf-badge">{batches.data?.length ?? 0}</span></div>
        <details>
          <summary>查看导入批次</summary>
          {batches.error ? <Notice tone="error">{batches.error}</Notice>
            : <BatchList batches={batches.data ?? []} accounts={accounts.accounts} onRolledBack={(text) => setFlash({ tone: 'ok', text })} />}
        </details>
      </article>
    </section>
  );
}

function sumCounts(data: StockActivityPage | null, types: StockActivityType[] | null) {
  if (!data) return 0;
  return data.type_totals.filter((t) => !types || types.includes(t.activity_type)).reduce((n, t) => n + t.count, 0);
}

function CashBand({ data, zen, active, onPick, loading, stale }: { data: StockActivityPage | null; zen: boolean; active: GroupID; onPick: (g: GroupID) => void; loading: boolean; stale: boolean }) {
  const pick = (types: StockActivityType[]) => {
    const items = (data?.type_totals ?? []).filter((t) => types.includes(t.activity_type));
    return { net: sum(items.map((t) => t.net_amount)), count: items.reduce((n, t) => n + t.count, 0) };
  };
  const cells: { id: GroupID; label: string; value: ReturnType<typeof pick> }[] = [
    { id: 'buy', label: '买入', value: pick(['BUY', 'DRIP']) },
    { id: 'sell', label: '卖出', value: pick(['SELL']) },
    { id: 'dividend', label: '股息 / DRIP / 利息', value: pick(['DIVIDEND', 'DRIP', 'INTEREST']) },
    { id: 'cash', label: '净出入金', value: pick(['DEPOSIT', 'WITHDRAWAL']) },
    { id: 'other', label: '费用 + 税', value: pick(['FEE', 'TAX']) },
  ];
  const all = sum((data?.type_totals ?? []).map((t) => t.net_amount));
  return (
    <div className={`pf-cashband${stale ? ' pf-stale' : ''}`} role="group" aria-label="现金流汇总（随筛选变化，点击筛选）" aria-busy={loading} inert={stale}>
      {cells.map((c) => (
        <button key={c.label} type="button" aria-pressed={active === c.id} onClick={() => onPick(active === c.id ? 'all' : c.id)}>
          <span>{c.label} <small>{c.value.count} 笔</small></span>
          <b className={tone(c.value.net)}>{data ? compactMoney(c.value.net, zen, true) : '—'}</b>
        </button>
      ))}
      <div className="pf-cashband-total">
        <span>区间现金净变动</span>
        <b className={tone(all)}>{data ? signedMoney(all, zen) : '—'}</b>
      </div>
    </div>
  );
}

function monthOf(ts: string) {
  return dateTime(ts).slice(0, 7);
}

function LedgerTable({ items, zen, merged, accountName, rows, setMode, pulse, accounts, defaultAccount, onFlash }: {
  items: StockActivity[]; zen: boolean; merged: boolean; accountName: (id: string) => string;
  rows: Map<string, RowMode>; setMode: (id: string, mode: RowMode | null) => void; pulse: string | null;
  accounts: StockAccount[]; defaultAccount: string; onFlash: (text: string, ok?: boolean) => void;
}) {
  const months = useMemo(() => {
    const out: { month: string; items: StockActivity[]; net: string }[] = [];
    for (const a of items) {
      const month = monthOf(a.occurred_at);
      const last = out.at(-1);
      if (last && last.month === month) { last.items.push(a); last.net = add(last.net, a.net_amount); }
      else out.push({ month, items: [a], net: a.net_amount });
    }
    return out;
  }, [items]);
  const cols = merged ? 11 : 10;
  return (
    <TableRegion label="股票流水表" className="pf-table-wrap--flat pf-ledger-wrap" sticky>
      <table className="pf-table pf-ledger">
        <thead><tr>
          <th scope="col">时间（美东）</th>
          {merged && <th scope="col">账户</th>}
          <th scope="col">类型</th>
          <th scope="col">代码</th>
          <th scope="col" className="num">股数 / 比例</th>
          <th scope="col" className="num">价格</th>
          <th scope="col" className="num">费用</th>
          <th scope="col" className="num">现金净额</th>
          <th scope="col">备注</th>
          <th scope="col">来源</th>
          <th scope="col"><span className="pf-sr">操作</span></th>
        </tr></thead>
        {months.map((m) => (
          <tbody key={m.month}>
            <tr className="pf-month-row"><th colSpan={cols} scope="colgroup">
              <span>{m.month}</span><span className="pf-muted">本页 {m.items.length} 笔 · 现金净变动 <b className={tone(m.net)}>{signedMoney(m.net, zen)}</b></span>
            </th></tr>
            {m.items.map((a) => <LedgerRow key={a.id} a={a} zen={zen} merged={merged} accountName={accountName} mode={rows.get(a.id) ?? null}
              setMode={(mode) => setMode(a.id, mode)} pulse={pulse === a.id} cols={cols} accounts={accounts} defaultAccount={defaultAccount} onFlash={onFlash} />)}
          </tbody>
        ))}
      </table>
    </TableRegion>
  );
}

function LedgerRow({ a, zen, merged, accountName, mode, setMode, pulse, cols, accounts, defaultAccount, onFlash }: {
  a: StockActivity; zen: boolean; merged: boolean; accountName: (id: string) => string; mode: RowMode | null; setMode: (m: RowMode | null) => void;
  pulse: boolean; cols: number; accounts: StockAccount[]; defaultAccount: string; onFlash: (text: string, ok?: boolean) => void;
}) {
  const when = dateTime(a.occurred_at);
  const label = activityLabels[a.activity_type];
  const open = mode !== null;
  const onClick = (event: MouseEvent<HTMLTableRowElement>) => {
    if ((event.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    setMode(open ? null : 'view');
  };
  return (
    <>
      <tr id={`act-${a.id}`} className={`pf-lrow is-clickable${open ? ' is-open' : ''}${pulse ? ' is-pulse' : ''}`} onClick={onClick}>
        <td className="pf-when"><time dateTime={a.occurred_at}>{when}</time></td>
        {merged && <td className="pf-muted">{accountName(a.account_id)}</td>}
        <td><span className="pf-typetag" data-kind={a.activity_type}><i aria-hidden="true" />{label}</span></td>
        <td><strong>{a.symbol ?? '—'}</strong></td>
        <td className="num">{a.activity_type === 'SPLIT' ? `×${a.split_ratio ?? '—'}` : quantity(a.qty)}</td>
        <td className="num" title={price(a.price, zen)}>{price2(a.price, zen)}</td>
        <td className="num">{a.activity_type === 'SPLIT' || !a.qty ? '—' : money(a.fee, zen)}</td>
        <td className={`num ${tone(a.net_amount)}`}>{a.activity_type === 'SPLIT' ? '—' : signedMoney(a.net_amount, zen)}</td>
        <td className="pf-notes-cell" title={a.notes_md}>{a.notes_md.split('\n')[0]}</td>
        <td>{a.import_batch_id ? <span className="pf-badge" title={`导入批次 ${a.import_batch_id}`}>CSV</span> : <span className="pf-muted">手工</span>}</td>
        <td>
          <span className="pf-row-actions">
            <button type="button" className="pf-icon-btn pf-icon-btn--xs" aria-label={`编辑 ${when} ${label}`} disabled={zen} onClick={() => setMode(mode === 'edit' ? 'view' : 'edit')}><Pencil size={13} aria-hidden="true" /></button>
            <button type="button" className="pf-icon-btn pf-icon-btn--xs" aria-label={`删除 ${when} ${label}`} onClick={() => setMode(mode === 'delete' ? 'view' : 'delete')}><Trash2 size={13} aria-hidden="true" /></button>
            <button type="button" className="pf-expand" aria-expanded={open} aria-controls={`act-detail-${a.id}`} aria-label={`展开 ${when} ${label} 详情`} onClick={() => setMode(open ? null : 'view')}>
              <ChevronRight size={15} aria-hidden="true" /></button>
          </span>
        </td>
      </tr>
      <tr className="pf-dossier-row" data-open={open ? 'true' : 'false'}>
        <td colSpan={cols}>
          <Reveal open={open} id={`act-detail-${a.id}`}>
            <RowDetail a={a} zen={zen} mode={mode ?? 'view'} setMode={setMode} accounts={accounts} defaultAccount={defaultAccount} onFlash={onFlash} when={when} label={label} />
          </Reveal>
        </td>
      </tr>
    </>
  );
}

function RowDetail({ a, zen, mode, setMode, accounts, defaultAccount, onFlash, when, label }: {
  a: StockActivity; zen: boolean; mode: RowMode; setMode: (m: RowMode | null) => void; accounts: StockAccount[];
  defaultAccount: string; onFlash: (text: string, ok?: boolean) => void; when: string; label: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api.deleteStockActivity(a.id);
      bumpStockRevision();
      onFlash(`已删除 ${label} ${a.symbol ?? ''}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="pf-ldetail" onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); setMode(mode === 'view' ? null : 'view'); } }}>
      {mode === 'edit' && <ActivityEditor activity={a} accounts={accounts} defaultAccount={a.account_id} zen={zen} variant="row" regionLabel={`编辑流水 ${when} ${label}`}
        onSaved={() => { onFlash(`已保存 ${label} ${a.symbol ?? ''}`); setMode('view'); }} onCancel={() => setMode('view')} />}
      {mode === 'copy' && <ActivityEditor activity={null} preset={presetFromActivity(a)} accounts={accounts} defaultAccount={defaultAccount || a.account_id} zen={zen} variant="row"
        regionLabel={`复制为新流水 ${label}`} submitLabel="记为新流水" onSaved={(saved) => { onFlash(`已复制为新 ${activityLabels[saved.activity_type]} ${saved.symbol ?? ''}`); setMode(null); }}
        onCancel={() => setMode('view')} />}
      {mode !== 'edit' && mode !== 'copy' && <>
        <div className="pf-ldetail-grid">
          <div className="pf-ldetail-notes">
            <h3>备注</h3>
            {a.notes_md.trim() ? <div className="pf-md"><Markdown source={a.notes_md} /></div> : <p className="pf-muted">无备注</p>}
          </div>
          <dl className="pf-meta">
            <div><dt>流水 ID</dt><dd><code>{a.id}</code></dd></div>
            <div><dt>发生时间（UTC 原值）</dt><dd><code>{a.occurred_at}</code></dd></div>
            <div><dt>录入时间</dt><dd>{dateTime(a.created_at)}</dd></div>
            <div><dt>导入批次</dt><dd>{a.import_batch_id ? <code>{a.import_batch_id}</code> : '手工录入'}</dd></div>
          </dl>
        </div>
        {mode === 'delete' ? <div className="pf-confirm pf-confirm--bar" role="group" aria-label="删除确认">
          <span>删除后整本账会重放校验；若会导致卖出股数超过持仓等矛盾，系统会拒绝删除。</span>
          <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => { setError(null); setMode('view'); }}>保留</button>
          <button type="button" className="pf-btn pf-btn--sm pf-btn--danger" disabled={busy} onClick={() => void remove()}>{busy ? '删除中…' : '确认删除'}</button>
        </div> : <div className="pf-ldetail-actions">
          <button type="button" className="pf-btn pf-btn--sm" disabled={zen} onClick={() => setMode('edit')}><Pencil size={13} aria-hidden="true" />编辑</button>
          <button type="button" className="pf-btn pf-btn--sm" disabled={zen} onClick={() => setMode('copy')}><Copy size={13} aria-hidden="true" />复制为新</button>
          <button type="button" className="pf-btn pf-btn--sm pf-btn--danger" onClick={() => setMode('delete')}><Trash2 size={13} aria-hidden="true" />删除</button>
        </div>}
        {error && <Notice tone="error" title="无法删除">{error}</Notice>}
      </>}
    </div>
  );
}
