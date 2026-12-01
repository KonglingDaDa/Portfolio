import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { ArrowDownUp, ChevronRight, Pencil, Search, Sparkles } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { InfoTip } from '../../components/ui/InfoTip';
import { api } from '../../contracts/api';
import type { HoldingPosition, HoldingStatus, StockAccount, StockAuditResponse } from '../../contracts/types';
import { AuditReport } from './ai/AuditReport';
import { useAudit } from './ai/useAudit';
import { HoldingDossier } from './HoldingDossier';
import type { QuickKind } from './HoldingDossier';
import { StockCommandBar, useRecordAction } from './StockCommandBar';
import { StockPriceRuler } from './StockPriceRuler';
import { StockSparkline } from './StockSparkline';
import { holdingKey } from './lib/aggregate';
import { add, sign, sum } from './lib/decimal';
import { dayET, fpct, money, pct, price, price2, quantity, signedMoney, tone } from './lib/format';
import { selectStockAccount, thresholdsOf, useAssetClasses, useLoader, useStockAccounts, useStockPrefs, useStockRevision } from './lib/hooks';
import { daysBetween, num } from './lib/series';
import { Empty, Notice, PageHead, Reveal, Segmented, Skeleton, TableRegion } from './ui';

type StatusView = HoldingStatus | 'ALL';
type SortKey = 'symbol' | 'qty' | 'market' | 'pnl' | 'day' | 'weight' | 'stop';
interface SortState { key: SortKey; dir: 'ascending' | 'descending' }

const sortPills: { value: SortKey; label: string }[] = [
  { value: 'market', label: '市值' }, { value: 'pnl', label: '浮盈%' }, { value: 'day', label: '今日' }, { value: 'weight', label: '权重' }, { value: 'stop', label: '距止损' },
];
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function sortValue(h: HoldingPosition, key: SortKey): number | string | null {
  switch (key) {
    case 'symbol': return h.symbol;
    case 'qty': return num(h.qty);
    case 'market': return num(h.market_value ?? h.cost_basis);
    case 'pnl': return num(h.unrealized_pct);
    case 'day': return num(h.day_pnl);
    case 'weight': return num(h.portfolio_weight_pct);
    case 'stop': return num(h.stop_distance_pct);
  }
}

function sortRows(rows: HoldingPosition[], sort: SortState) {
  const factor = sort.dir === 'ascending' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = sortValue(a, sort.key), y = sortValue(b, sort.key);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return factor * (typeof x === 'string' || typeof y === 'string' ? collator.compare(String(x), String(y)) : x - y);
  });
}

function parseFocus(raw: string | null) {
  if (!raw) return null;
  const [account = '', symbol = '', zone] = raw.split(':');
  return account && symbol ? { key: `${account}:${symbol.toUpperCase()}`, account, symbol: symbol.toUpperCase(), zone: zone ?? null } : null;
}

export function StockHoldingsPage() {
  const { prefs, search } = useAppShell();
  const zen = prefs.zen_mode;
  const accounts = useStockAccounts();
  const rev = useStockRevision();
  const limits = thresholdsOf(useStockPrefs().data);
  const classes = useAssetClasses();
  const record = useRecordAction();
  const scope = accounts.selected ? { account_id: accounts.selected } : {};
  const openRows = useLoader(`hold:OPEN:${accounts.selected}:${rev}`, (signal) => api.getHoldings({ ...scope, status: 'OPEN' }, signal));
  const closedRows = useLoader(`hold:CLOSED:${accounts.selected}:${rev}`, (signal) => api.getHoldings({ ...scope, status: 'CLOSED' }, signal));
  const symbols = useMemo(() => [...new Set((openRows.data ?? []).map((h) => h.symbol))].sort().join(','), [openRows.data]);
  const sparkFrom = useMemo(() => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 50); return d.toISOString().slice(0, 10); }, []);
  const quotes = useLoader(`spark:${symbols}:${rev}`, (signal) => symbols ? api.listQuotes({ symbols, date_from: sparkFrom, adjust: 'splits' }, signal) : Promise.resolve([]));
  const sparks = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const q of quotes.data ?? []) map.set(q.symbol, [...(map.get(q.symbol) ?? []), num(q.adjusted_close) ?? 0]);
    for (const [k, v] of map) map.set(k, v.slice(-30));
    return map;
  }, [quotes.data]);

  const [status, setStatus] = useState<StatusView>('OPEN');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState>({ key: 'market', dir: 'descending' });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [action, setAction] = useState<{ key: string; kind: QuickKind } | null>(null);
  const [pulse, setPulse] = useState<string | null>(null);
  const [planFocus, setPlanFocus] = useState<string | null>(null);
  const merged = !accounts.selected && accounts.accounts.length > 1;
  const accountName = (id: string) => accounts.accounts.find((a) => a.id === id)?.name ?? id;
  const focus = parseFocus(new URLSearchParams(search).get('focus'));
  const handled = useRef<string | null>(null);

  const matches = (h: HoldingPosition) => {
    const q = query.trim().toLowerCase();
    return !q || h.symbol.toLowerCase().includes(q) || h.name.toLowerCase().includes(q);
  };
  const open = useMemo(() => sortRows((openRows.data ?? []).filter(matches), sort), [openRows.data, sort, query]);
  const closed = useMemo(() => sortRows((closedRows.data ?? []).filter(matches), sort.key === 'symbol' ? sort : { key: 'symbol', dir: 'ascending' }), [closedRows.data, sort, query]);

  // ?focus=account:SYMBOL[:plan] — expand, scroll into view and pulse once per link.
  useEffect(() => {
    if (!focus || openRows.loading || closedRows.loading || handled.current === `${focus.key}:${focus.zone}`) return;
    if (accounts.selected && accounts.selected !== focus.account && accounts.accounts.some((a) => a.id === focus.account)) {
      selectStockAccount(focus.account);
      return;
    }
    const inOpen = openRows.data?.some((h) => holdingKey(h) === focus.key);
    const inClosed = closedRows.data?.some((h) => holdingKey(h) === focus.key);
    if (!openRows.data || !closedRows.data) return;
    handled.current = `${focus.key}:${focus.zone}`;
    if (!inOpen && !inClosed) return;
    if (!inOpen && status === 'OPEN') setStatus('CLOSED');
    setQuery('');
    setExpanded(new Set([focus.key]));
    setPlanFocus(focus.zone === 'plan' ? focus.key : null);
    setPulse(focus.key);
    window.setTimeout(() => setPulse(null), 900);
    requestAnimationFrame(() => document.getElementById(rowId(focus.key))?.scrollIntoView({ block: 'center' }));
  }, [focus?.key, focus?.zone, openRows.data, closedRows.data, openRows.loading, closedRows.loading, accounts.selected]);

  function toggle(key: string, multi: boolean) {
    setPlanFocus(null);
    setExpanded((prev) => {
      const next = new Set(multi ? prev : prev.has(key) ? [key] : []);
      if (prev.has(key)) next.delete(key); else next.add(key);
      return next;
    });
    if (action?.key === key) setAction(null);
  }
  function openWith(key: string, kind: QuickKind) {
    setExpanded((prev) => (prev.has(key) ? prev : new Set([key])));
    setAction({ key, kind });
  }
  function planWith(key: string) {
    setExpanded((prev) => (prev.has(key) ? prev : new Set([key])));
    setPlanFocus(key);
  }
  function sortBy(key: SortKey) {
    setSort((prev) => ({ key, dir: prev.key === key ? (prev.dir === 'ascending' ? 'descending' : 'ascending') : key === 'symbol' ? 'ascending' : 'descending' }));
  }

  const counts = { OPEN: openRows.data?.length ?? 0, CLOSED: closedRows.data?.length ?? 0 };
  const loading = (openRows.loading && !openRows.data) || (closedRows.loading && !closedRows.data);
  const error = openRows.error ?? closedRows.error;
  const stale = Boolean(openRows.stale || closedRows.stale);

  const dupSymbols = useMemo(() => {
    const seen = new Map<string, number>();
    for (const h of [...(openRows.data ?? []), ...(closedRows.data ?? [])]) seen.set(h.symbol, (seen.get(h.symbol) ?? 0) + 1);
    return new Set([...seen.entries()].filter(([, n]) => n > 1).map(([s]) => s));
  }, [openRows.data, closedRows.data]);
  const rowProps = { zen, merged, dupSymbols, accountName, expanded, toggle, openWith, planWith, action, setAction, pulse, planFocus, limits, classes, sparks, accounts: accounts.accounts };
  const stockAudit = useStockAudit(accounts.selected);
  return (
    <section className="pf-page pf-stocks" aria-labelledby="page-title">
      <PageHead title="持仓明细" info="点击任意持仓在原地展开四宫格档案：FIFO 税批与卖出预演、止损 / 目标计划、价格买卖点、流水时间轴。加仓、减仓、记分红与改价都在行内完成。"
        actions={<StockAuditTrigger audit={stockAudit} />} />
      <StockCommandBar valuation holdings={openRows.data} onRecord={record} />
      {stockAudit.audit.state && <AuditReport title="纪律与风控盲区体检" state={stockAudit.audit.state} zen={zen} findingsTitle="仓位与计划盲区"
        scope={`${accounts.selected ? accountName(accounts.selected) : '全部未归档账户'}${stockAudit.external ? ' · 含公开公告' : ''}`}
        onRerun={stockAudit.audit.start} onClose={stockAudit.audit.close} />}
      {error && <Notice tone="error" title="持仓加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={() => { openRows.reload(); closedRows.reload(); }}>重试</button>}>{error}</Notice>}
      <div className={`pf-data${stale ? ' pf-stale' : ''}`} aria-busy={stale} inert={stale}>
      {openRows.data && closedRows.data && <SummaryBand rows={openRows.data} allRows={[...openRows.data, ...closedRows.data]} zen={zen} />}
      <div className="pf-card pf-holdings-card">
        <div className="pf-toolbar">
          <Segmented label="持仓状态" value={status} onChange={(v) => { setStatus(v); setExpanded(new Set()); }} size="sm"
            options={[{ value: 'OPEN', label: `持仓中 ${counts.OPEN}` }, { value: 'CLOSED', label: `已清仓 ${counts.CLOSED}` }, { value: 'ALL', label: `全部 ${counts.OPEN + counts.CLOSED}` }]} />
          <label className="pf-search"><Search size={14} aria-hidden="true" />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="代码 / 名称" aria-label="搜索持仓代码或名称" />
          </label>
          <span className="pf-toolbar-spacer" />
          <span className="pf-sort-pills"><ArrowDownUp size={13} aria-hidden="true" />
            <Segmented label="排序" value={sort.key} onChange={sortBy} size="sm" options={sortPills.map((s) => ({ ...s, label: <>{s.label}{sort.key === s.value ? (sort.dir === 'descending' ? ' ↓' : ' ↑') : ''}</> }))} />
          </span>
        </div>
        {loading && <Skeleton />}
        {!loading && !error && status !== 'CLOSED' && (openRows.data?.length ?? 0) === 0 && <Empty title="暂无持仓">在「交易数据」录入买入流水后自动生成 FIFO 批次。</Empty>}
        {status !== 'CLOSED' && open.length > 0 && <OpenTable rows={open} sort={sort} onSort={sortBy} {...rowProps} />}
        {status === 'ALL' && closed.length > 0 && <h2 className="pf-subhead">已清仓</h2>}
        {status !== 'OPEN' && closed.length > 0 && <ClosedTable rows={closed} {...rowProps} />}
        {!loading && !error && status === 'CLOSED' && closed.length === 0 && <Empty title="暂无已清仓标的">全部卖出的标的会保留已实现盈亏与复盘笔记。</Empty>}
      </div>
      </div>
    </section>
  );
}

const rowId = (key: string) => `holding-${key.replace(/[^A-Za-z0-9_-]/g, '_')}`;

/**
 * 「纪律与风控盲区体检」: concentration, holdings without a stop/target plan, cash drift and
 * optional public filings, scoped to the selected account. No price predictions by contract.
 */
function useStockAudit(accountId: string) {
  const [external, setExternal] = useState(false);
  const request = { ...(accountId ? { account_id: accountId } : {}), ...(external ? { use_external_search: true } : {}) };
  const audit = useAudit(JSON.stringify(request), (signal) => api.auditStocks(request, signal),
    (r: StockAuditResponse) => ({ summary: r.summary, findings: r.findings, sources: r.external_sources, zen_redacted: r.zen_redacted, insufficient_evidence: r.insufficient_evidence }));
  return { external, setExternal, audit };
}

function StockAuditTrigger({ audit: { external, setExternal, audit } }: { audit: ReturnType<typeof useStockAudit> }) {
  return (
    <div className="pf-audit-tools">
      <label className="pf-audit-check" title="仅通过设置中的白名单搜索抓取公开公告，并按美东收盘时间锁定上限">
        <input type="checkbox" checked={external} onChange={(e) => setExternal(e.target.checked)} />结合最新公开公告
      </label>
      <button type="button" className="ai-trigger" aria-expanded={audit.open} disabled={audit.state?.status === 'loading'} onClick={audit.start}>
        <Sparkles size={14} aria-hidden="true" />{audit.state?.status === 'loading' ? '体检中…' : '纪律与风控盲区体检'}
      </button>
    </div>
  );
}

interface RowCtx {
  zen: boolean; merged: boolean; dupSymbols: Set<string>; accountName: (id: string) => string; expanded: Set<string>;
  toggle: (key: string, multi: boolean) => void; openWith: (key: string, kind: QuickKind) => void; planWith: (key: string) => void;
  action: { key: string; kind: QuickKind } | null; setAction: (a: { key: string; kind: QuickKind } | null) => void;
  pulse: string | null; planFocus: string | null; limits: ReturnType<typeof thresholdsOf>; classes: ReadonlyMap<string, string>;
  sparks: Map<string, number[]>; accounts: StockAccount[];
}

function SummaryBand({ rows, allRows, zen }: { rows: HoldingPosition[]; allRows: HoldingPosition[]; zen: boolean }) {
  const priced = rows.every((h) => h.market_value != null);
  const market = priced ? sum(rows.map((h) => h.market_value ?? '0')) : null;
  const cost = sum(rows.map((h) => h.cost_basis));
  const unrealized = priced ? sum(rows.map((h) => h.unrealized_pnl ?? '0')) : null;
  const day = rows.every((h) => h.day_pnl != null) ? sum(rows.map((h) => h.day_pnl ?? '0')) : null;
  const realized = sum(allRows.map((h) => h.realized_pnl));
  const dividends = sum(allRows.map((h) => h.net_dividends));
  const tax = sum(allRows.map((h) => h.tax_withheld));
  const quoteDates = [...new Set(rows.flatMap((h) => h.quote ? [h.quote.quote_date] : []))].sort();
  const quoteDate = quoteDates.length > 1 ? `${quoteDates[0]}–${quoteDates.at(-1)}` : quoteDates[0] ?? '—';
  const bySymbol = new Map<string, number>();
  for (const h of rows) bySymbol.set(h.symbol, (bySymbol.get(h.symbol) ?? 0) + (num(h.market_value) ?? 0));
  const values = [...bySymbol.entries()].sort((a, b) => b[1] - a[1]);
  const total = values.reduce((acc, [, v]) => acc + v, 0) || 1;
  const shares = values.map(([, v]) => v / total);
  const navWeights = new Map<string, number>();
  for (const h of rows) navWeights.set(h.symbol, (navWeights.get(h.symbol) ?? 0) + (num(h.portfolio_weight_pct) ?? 0));
  const top = [...navWeights.entries()].sort((a, b) => b[1] - a[1]);
  const effective = shares.length ? 1 / shares.reduce((acc, s) => acc + s * s, 0) : null;
  const pnlPct = unrealized && sign(cost) > 0 ? ((num(unrealized) ?? 0) / (num(cost) ?? 1)) * 100 : null;
  const cells: [string, ReactNode, string?, ReactNode?][] = [
    ['持仓市值', money(market, zen)],
    ['总成本', money(cost, zen)],
    ['浮动盈亏', <>{signedMoney(unrealized, zen)} <small>{fpct(pnlPct, 1, true)}</small></>, tone(unrealized)],
    ['持仓今日变动', signedMoney(day, zen), tone(day), `在仓股数 × 收盘价日变动；以各标的前一收盘价为基准，估值截至 ${quoteDate} 收盘。不含当日现金利息、费税，与总览账户净值日变动口径不同。`],
    ['累计已实现', signedMoney(realized, zen), tone(realized), '合并在仓与已清仓标的的累计已实现盈亏，不受下方持仓状态或搜索筛选影响。'],
    ['累计股息', sign(dividends) === 0 ? '—' : money(dividends, zen), '', <>含在仓与已清仓标的的累计股息及股息再投资；预扣税单列{sign(tax) !== 0 ? ` ${money(tax, zen)}` : ''}。</>],
  ];
  return (
    <div className="pf-sumband" role="group" aria-label="持仓汇总">
      {cells.map(([label, value, cls, info]) => <div key={label}><span>{label}{info && <InfoTip content={info} label={`${label}口径`} />}</span><b className={cls}>{value}</b></div>)}
      <div className="pf-sumband-conc">
        <span>集中度（占净值）</span>
        <b>Top1 {top[0]?.[0] ?? '—'} {fpct(top[0]?.[1] ?? null, 1)} · Top3 {fpct(top.slice(0, 3).reduce((a, [, w]) => a + w, 0), 1)}</b>
        <small>有效持仓数 {effective == null ? '—' : effective.toFixed(1)}</small>
      </div>
    </div>
  );
}

function SortHeader({ label, k, sort, onSort, num: numeric = true, className }: { label: string; k: SortKey; sort: SortState; onSort: (k: SortKey) => void; num?: boolean; className?: string }) {
  const cls = [numeric ? 'num' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <th scope="col" className={cls || undefined} aria-sort={sort.key === k ? sort.dir : undefined}>
      <button type="button" className="pf-th-sort" aria-description="可排序" onClick={() => onSort(k)}>{label}<i aria-hidden="true" /></button>
    </th>
  );
}

function rowKeyNav(event: KeyboardEvent<HTMLTableSectionElement>, ctx: RowCtx) {
  const target = event.target as HTMLElement;
  const button = target.closest<HTMLButtonElement>('button[data-row-toggle]');
  if (!button) return;
  const key = button.dataset.rowToggle ?? '';
  const all = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-row-toggle]'));
  const index = all.indexOf(button);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    all[Math.min(Math.max(index + (event.key === 'ArrowDown' ? 1 : -1), 0), all.length - 1)]?.focus();
  } else if (event.key === 'ArrowRight' && !ctx.expanded.has(key)) {
    event.preventDefault();
    ctx.toggle(key, false);
  } else if ((event.key === 'ArrowLeft' || event.key === 'Escape') && ctx.expanded.has(key)) {
    event.preventDefault();
    ctx.toggle(key, true);
  }
}

function useRowClick(ctx: RowCtx, key: string) {
  return (event: MouseEvent<HTMLTableRowElement>) => {
    if ((event.target as HTMLElement).closest('button, a, input, select, textarea, label')) return;
    ctx.toggle(key, event.shiftKey);
  };
}

function DossierRow({ h, ctx, colSpan }: { h: HoldingPosition; ctx: RowCtx; colSpan: number }) {
  const key = holdingKey(h);
  const isOpen = ctx.expanded.has(key);
  return (
    <tr className="pf-dossier-row" data-open={isOpen ? 'true' : 'false'}
      onKeyDown={(e) => { if (e.key === 'Escape' && isOpen && !e.defaultPrevented) { ctx.toggle(key, true); document.querySelector<HTMLButtonElement>(`button[data-row-toggle="${CSS.escape(key)}"]`)?.focus(); } }}>
      <td colSpan={colSpan}>
        <Reveal open={isOpen} id={`dossier-${rowId(key)}`}>
          <HoldingDossier holding={h} accounts={ctx.accounts} accountName={ctx.accountName(h.account_id)} labelSuffix={ctx.dupSymbols.has(h.symbol) ? `（${ctx.accountName(h.account_id)}）` : ''} zen={ctx.zen} stopAlert={ctx.limits.stopAlert}
            action={ctx.action?.key === key ? ctx.action.kind : null} onAction={(kind) => ctx.setAction(kind ? { key, kind } : null)} focusPlan={ctx.planFocus === key} />
        </Reveal>
      </td>
    </tr>
  );
}

function SymbolCell({ h, ctx }: { h: HoldingPosition; ctx: RowCtx }) {
  const key = holdingKey(h);
  const isOpen = ctx.expanded.has(key);
  return (
    <th scope="row">
      <div className="pf-symcell">
        <button type="button" className="pf-expand" data-row-toggle={key} aria-expanded={isOpen} aria-controls={`dossier-${rowId(key)}`}
          aria-label={`展开 ${h.symbol} 档案${ctx.dupSymbols.has(h.symbol) ? `（${ctx.accountName(h.account_id)}）` : ''}`} onClick={(e) => ctx.toggle(key, e.shiftKey)}>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
        <span className="pf-sym"><strong>{h.symbol}{ctx.merged && <span className="pf-acct-tag">{ctx.accountName(h.account_id)}</span>}</strong><small>{h.name}</small></span>
        {h.status === 'OPEN' && <StockSparkline closes={ctx.sparks.get(h.symbol) ?? []} symbol={h.symbol} />}
      </div>
    </th>
  );
}

function OpenTable({ rows, sort, onSort, ...ctx }: RowCtx & { rows: HoldingPosition[]; sort: SortState; onSort: (k: SortKey) => void }) {
  const { zen, limits, classes } = ctx;
  const totals = {
    market: rows.every((h) => h.market_value != null) ? sum(rows.map((h) => h.market_value ?? '0')) : null,
    unrealized: rows.every((h) => h.unrealized_pnl != null) ? sum(rows.map((h) => h.unrealized_pnl ?? '0')) : null,
    day: rows.every((h) => h.day_pnl != null) ? sum(rows.map((h) => h.day_pnl ?? '0')) : null,
    realized: sum(rows.map((h) => add(h.realized_pnl, h.net_dividends))),
  };
  const maxWeight = Math.max(...rows.map((h) => num(h.portfolio_weight_pct) ?? 0), (limits.concentration ?? 15) * 1.25, 1);
  return (
    <TableRegion label="当前持仓表" className="pf-table-wrap--flat pf-holdings-wrap" sticky>
      <table className="pf-table pf-holdings">
        <caption className="pf-sr">当前持仓，按{sortPills.find((s) => s.value === sort.key)?.label ?? '代码'}{sort.dir === 'descending' ? '降序' : '升序'}；点击行或按 → 展开档案，Shift 点击可同时展开多行</caption>
        <thead><tr>
          <SortHeader label="代码 / 名称 · 30 日" k="symbol" sort={sort} onSort={onSort} num={false} />
          <SortHeader label="股数" k="qty" sort={sort} onSort={onSort} />
          <th scope="col" className="num">均价</th>
          <th scope="col" className="num">现价 · 今日</th>
          <SortHeader label="市值 · 权重" k="weight" sort={sort} onSort={onSort} />
          <SortHeader label="浮动盈亏" k="pnl" sort={sort} onSort={onSort} />
          <SortHeader label="今日盈亏" k="day" sort={sort} onSort={onSort} className="col-day" />
          <SortHeader label="止损 ─ 均价 ─ 现价 ─ 目标" k="stop" sort={sort} onSort={onSort} num={false} />
          <th scope="col" className="num col-real">已实现 + 股息</th>
        </tr></thead>
        <tbody onKeyDown={(e) => rowKeyNav(e, ctx)}>
          {rows.map((h) => {
            const key = holdingKey(h);
            const weight = num(h.portfolio_weight_pct);
            const limit = classes.get(h.symbol) === 'ETF' ? limits.etfConcentration : limits.concentration;
            const over = limit != null && weight != null && weight > limit;
            const source = !h.quote ? 'none' : h.quote.source === 'MANUAL' ? 'manual' : 'live';
            const realizedDiv = add(h.realized_pnl, h.net_dividends);
            return (
              <Fragment key={key}>
                <RowShell h={h} ctx={ctx}>
                  <SymbolCell h={h} ctx={ctx} />
                  <td className="num">{quantity(h.qty)}</td>
                  <td className="num" title={price(h.avg_cost, zen)}>{price2(h.avg_cost, zen)}</td>
                  <td className="num">
                    <span className="pf-pricecell">
                      <span className={`pf-src is-${source}`} title={h.quote ? `收盘日 ${h.quote.quote_date} · ${h.quote.source}` : '暂无行情，沿用最近成交价'} aria-label={h.quote ? `行情来源 ${h.quote.source}` : '无行情'} role="img" />
                      <span title={price(h.latest_price, zen)}>{price2(h.latest_price, zen)}</span>
                      <button type="button" className="pf-icon-btn pf-icon-btn--xs" aria-label={`手动改价 ${h.symbol}`} title={zen ? '关闭隐私模式后可改价' : '行内手动改价'}
                        disabled={zen} onClick={() => ctx.openWith(key, 'quote')}><Pencil size={12} aria-hidden="true" /></button>
                    </span>
                    <small className={tone(h.day_change_pct)}>{pct(h.day_change_pct, 2, true)}</small>
                  </td>
                  <td className="num">
                    <span>{money(h.market_value, zen)}</span>
                    <span className={`pf-wbar${over ? ' is-over' : ''}`} role="img" aria-label={`占净值 ${fpct(weight, 1)}${over ? `，超过 ${limit}% 上限` : ''}`}>
                      <i style={{ inlineSize: `${Math.min(((weight ?? 0) / maxWeight) * 100, 100)}%` }} />
                      {limit != null && <b style={{ insetInlineStart: `${Math.min((limit / maxWeight) * 100, 100)}%` }} />}
                    </span>
                    <small className={over ? 'is-warn' : undefined}>{fpct(weight, 1)}</small>
                  </td>
                  <td className={`num ${tone(h.unrealized_pnl)}`}>{signedMoney(h.unrealized_pnl, zen)}<small>{pct(h.unrealized_pct, 2, true)}</small></td>
                  <td className={`num col-day ${tone(h.day_pnl)}`}>{signedMoney(h.day_pnl, zen)}</td>
                  <td className="pf-ruler-cell">
                    <StockPriceRuler symbol={h.symbol} alertPct={limits.stopAlert} onSetPlan={() => ctx.planWith(key)}
                      input={{ stop: h.plan?.stop_price ?? null, avg: h.avg_cost, price: h.latest_price, target: h.plan?.target_price ?? null }} />
                  </td>
                  <td className={`num col-real ${tone(realizedDiv)}`}>{signedMoney(realizedDiv, zen)}<small>股息 {sign(h.net_dividends) === 0 ? '—' : money(h.net_dividends, zen)}</small></td>
                </RowShell>
                <DossierRow h={h} ctx={ctx} colSpan={9} />
              </Fragment>
            );
          })}
        </tbody>
        <tfoot><tr>
          <td colSpan={4}>合计 {rows.length} 个持仓</td>
          <td className="num">{money(totals.market, zen)}</td>
          <td className={`num ${tone(totals.unrealized)}`}>{signedMoney(totals.unrealized, zen)}</td>
          <td className={`num col-day ${tone(totals.day)}`}>{signedMoney(totals.day, zen)}</td>
          <td />
          <td className={`num col-real ${tone(totals.realized)}`}>{signedMoney(totals.realized, zen)}</td>
        </tr></tfoot>
      </table>
    </TableRegion>
  );
}

function RowShell({ h, ctx, children }: { h: HoldingPosition; ctx: RowCtx; children: ReactNode }) {
  const key = holdingKey(h);
  const onClick = useRowClick(ctx, key);
  return (
    <tr id={rowId(key)} className={`pf-hrow is-clickable${ctx.expanded.has(key) ? ' is-open' : ''}${ctx.pulse === key ? ' is-pulse' : ''}`} onClick={onClick}>
      {children}
    </tr>
  );
}

function ClosedTable({ rows, ...ctx }: RowCtx & { rows: HoldingPosition[] }) {
  const { zen } = ctx;
  return (
    <TableRegion label="已清仓历史表" className="pf-table-wrap--flat pf-holdings-wrap" sticky>
      <table className="pf-table pf-holdings">
        <thead><tr>
          <th scope="col">代码 / 名称</th>
          <th scope="col">首买 → 清仓</th>
          <th scope="col" className="num">持有天数</th>
          <th scope="col" className="num">已实现</th>
          <th scope="col" className="num">收益率</th>
          <th scope="col" className="num">股息</th>
          <th scope="col" className="num">合计</th>
        </tr></thead>
        <tbody onKeyDown={(e) => rowKeyNav(e, ctx)}>
          {rows.map((h) => {
            const key = holdingKey(h);
            const total = add(h.realized_pnl, h.net_dividends);
            const first = h.first_opened_at ? dayET(h.first_opened_at) : null;
            const last = h.last_activity_at ? dayET(h.last_activity_at) : null;
            return (
              <Fragment key={key}>
                <RowShell h={h} ctx={ctx}>
                  <SymbolCell h={h} ctx={ctx} />
                  <td>{first ?? '—'} → {last ?? '—'}</td>
                  <td className="num">{first && last ? daysBetween(first, last) : '—'}</td>
                  <td className={`num ${tone(h.realized_pnl)}`}>{signedMoney(h.realized_pnl, zen)}</td>
                  <td className={`num ${tone(h.realized_pct)}`}>{pct(h.realized_pct, 2, true)}</td>
                  <td className="num">{sign(h.net_dividends) === 0 ? '—' : money(h.net_dividends, zen)}</td>
                  <td className={`num ${tone(total)}`}><strong>{signedMoney(total, zen)}</strong></td>
                </RowShell>
                <DossierRow h={h} ctx={ctx} colSpan={7} />
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </TableRegion>
  );
}
