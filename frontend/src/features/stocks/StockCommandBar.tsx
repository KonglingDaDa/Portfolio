import { useMemo, useState } from 'react';
import { CalendarRange, Plus, RefreshCw, X } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { api } from '../../contracts/api';
import type { HoldingPosition, QuoteRefresh } from '../../contracts/types';
import { errorText } from './lib/format';
import { bumpStockRevision, selectStockAccount, useLoader, useStockAccounts, useStockRevision } from './lib/hooks';
import { rangePresets, useStockRange } from './lib/range';
import { Notice } from './ui';

// Single-row stock command bar (replaces the per-page AccountBar): account picker, shared
// URL range, EOD telemetry, refresh and record. Account create / rename / archive live in
// Settings → 股票组合.

export interface QuoteTelemetry { asOf: string | null; total: number; fresh: number; manual: number; stale: string[]; missing: string[]; sources: string[] }

/** Business days between two ISO dates (weekends skipped; exchange holidays ignored). */
function businessGap(from: string, to: string) {
  let gap = 0;
  const cursor = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (cursor < end && gap < 60) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) gap += 1;
  }
  return gap;
}

export function quoteTelemetry(holdings: HoldingPosition[]): QuoteTelemetry {
  const open = holdings.filter((h) => h.status === 'OPEN');
  const bySymbol = new Map<string, HoldingPosition>();
  for (const h of open) bySymbol.set(h.symbol, h);
  const quotes = [...bySymbol.values()];
  const asOf = quotes.reduce<string | null>((max, h) => (h.quote && (!max || h.quote.quote_date > max) ? h.quote.quote_date : max), null);
  const stale = quotes.filter((h) => h.quote && asOf && businessGap(h.quote.quote_date, asOf) >= 2).map((h) => h.symbol);
  const missing = quotes.filter((h) => !h.quote).map((h) => h.symbol);
  const manual = quotes.filter((h) => h.quote?.source === 'MANUAL').length;
  const sources = [...new Set(quotes.flatMap((h) => (h.quote ? [h.quote.source] : [])))].sort();
  return { asOf, total: quotes.length, fresh: quotes.length - stale.length - missing.length, manual, stale, missing, sources };
}

export function StockCommandBar({ showRange = true, holdings, onRecord, valuation }: {
  showRange?: boolean;
  /** Pages that already load OPEN holdings pass them to avoid a second request. */
  holdings?: HoldingPosition[] | null;
  onRecord?: () => void;
  /** Holdings page: "估值日 … 收盘" instead of the range pills. */
  valuation?: boolean;
}) {
  const { navigate, prefs } = useAppShell();
  const accounts = useStockAccounts();
  const revision = useStockRevision();
  const { range, setRange } = useStockRange();
  const own = useLoader(`telemetry:${accounts.selected}:${revision}:${holdings === undefined}`, (signal) => holdings === undefined
    ? api.getHoldings({ status: 'OPEN', ...(accounts.selected ? { account_id: accounts.selected } : {}) }, signal)
    : Promise.resolve([] as HoldingPosition[]));
  const rows = holdings === undefined ? own.data : holdings;
  const telemetry = useMemo(() => (rows ? quoteTelemetry(rows) : null), [rows]);
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState(range.from ?? '');
  const [to, setTo] = useState(range.to ?? '');
  const [refreshing, setRefreshing] = useState(false);
  const [result, setResult] = useState<{ ok: QuoteRefresh | null; error: string | null } | null>(null);

  async function refresh() {
    setRefreshing(true);
    setResult(null);
    try {
      const ok = await api.refreshQuotes({ symbols: [] });
      setResult({ ok, error: null });
      bumpStockRevision();
    } catch (e) {
      setResult({ ok: null, error: errorText(e) });
    } finally {
      setRefreshing(false);
    }
  }

  const status = !telemetry || telemetry.total === 0 ? 'idle'
    : telemetry.stale.length || telemetry.missing.length ? 'bad' : telemetry.manual ? 'warn' : 'ok';
  const statusText = !telemetry ? '读取行情…' : telemetry.total === 0 ? 'NO POSITIONS'
    : `${telemetry.fresh}/${telemetry.total} ${status === 'bad' ? 'STALE' : status === 'warn' ? 'MANUAL' : 'FRESH'}`;
  const statusTitle = telemetry ? [
    telemetry.stale.length ? `行情过期：${telemetry.stale.join('、')}` : '',
    telemetry.missing.length ? `暂无行情（沿用成交价）：${telemetry.missing.join('、')}` : '',
    telemetry.manual ? `${telemetry.manual} 个标的使用手动收盘价` : '',
  ].filter(Boolean).join('；') || '全部持仓收盘价已更新' : '';

  return (
    <div className="pf-cmdbar-wrap">
      <div className="pf-cmdbar" role="toolbar" aria-label="股票视图控制">
        <label className="pf-cmd-account">
          <span>账户</span>
          <select aria-label="股票账户" value={accounts.selected} onChange={(e) => selectStockAccount(e.target.value)} disabled={!accounts.loaded}>
            <option value="">全部合并</option>
            {accounts.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.is_archived ? '（已归档）' : ''}</option>)}
          </select>
        </label>
        {showRange && !valuation && <div className="pf-cmd-range">
          <div className="pf-seg pf-seg--sm" role="group" aria-label="统计区间">
            {rangePresets.map((key) => <button key={key} type="button" aria-pressed={range.preset === key} onClick={() => { setCustom(false); setRange(key); }}>{key}</button>)}
            <button type="button" aria-pressed={range.preset === null || custom} aria-expanded={custom} aria-label="自定义区间" title="自定义起止日期"
              onClick={() => { setCustom((v) => !v); setFrom(range.from ?? ''); setTo(range.to ?? ''); }}><CalendarRange size={13} aria-hidden="true" /></button>
          </div>
          {range.preset === null && !custom && <span className="pf-chip">{range.label}
            <button type="button" aria-label="清除自定义区间" onClick={() => setRange(null)}><X size={12} aria-hidden="true" /></button></span>}
          {custom && <form className="pf-cmd-custom" onSubmit={(e) => { e.preventDefault(); if (from || to) { setRange(`${from}~${to}`); setCustom(false); } }}>
            <input type="date" aria-label="区间起始日" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
            <span aria-hidden="true">→</span>
            <input type="date" aria-label="区间结束日" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            <button type="submit" className="pf-btn pf-btn--sm" disabled={!from && !to}>应用</button>
          </form>}
        </div>}
        {valuation && <span className="pf-cmd-valuation">估值日 <b>{telemetry?.asOf ?? '—'}</b> 收盘</span>}
        <span className="pf-cmd-spacer" />
        <span className={`pf-telemetry is-${status}`} title={statusTitle}>
          <i aria-hidden="true" />EOD {telemetry?.asOf ?? '—'} · {statusText}{telemetry?.sources.length ? ` · SRC ${telemetry.sources.join('/')}` : ''} · ET
        </span>
        <button type="button" className="pf-btn pf-btn--sm" onClick={() => void refresh()} disabled={refreshing}>
          <RefreshCw size={13} aria-hidden="true" className={refreshing ? 'pf-spin' : undefined} />{refreshing ? '拉取中…' : '刷新收盘价'}
        </button>
        {onRecord !== undefined
          ? <button type="button" className="pf-btn pf-btn--sm pf-btn--primary" onClick={onRecord} disabled={prefs.zen_mode}><Plus size={13} aria-hidden="true" />记一笔</button>
          : null}
      </div>
      {result && <RefreshSummary result={result} onClose={() => setResult(null)} onManual={() => navigate('stocks-holdings')} />}
      {accounts.error && <Notice tone="error">{accounts.error}</Notice>}
    </div>
  );
}

/** Navigates to the activities page with the inline entry bar open. */
export function useRecordAction() {
  const { navigate } = useAppShell();
  return () => navigate('stocks-activities', { params: { entry: 'new' }, preserveParams: true });
}

function RefreshSummary({ result, onClose, onManual }: { result: { ok: QuoteRefresh | null; error: string | null }; onClose: () => void; onManual: () => void }) {
  const close = <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={onClose}>知道了</button>;
  if (result.error) return <Notice tone="error" title="行情刷新失败" action={close}>{result.error}（离线时可在持仓明细行内手动改价）</Notice>;
  const items = result.ok?.results ?? [];
  const failed = items.filter((i) => i.error && !i.quote);
  const cached = items.filter((i) => i.used_cache);
  const fresh = items.length - failed.length - cached.length;
  return (
    <Notice tone={failed.length ? 'warn' : 'ok'} title="收盘价已刷新" action={<>{failed.length > 0 && <button type="button" className="pf-btn pf-btn--sm" onClick={onManual}>去手动改价</button>}{close}</>}>
      更新 {fresh} 个{cached.length ? `，沿用缓存 ${cached.length} 个` : ''}
      {failed.length ? `，失败 ${failed.length} 个（${failed.map((f) => f.symbol).join('、')}）` : ''}。
    </Notice>
  );
}
