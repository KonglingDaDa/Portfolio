import { useEffect, useLayoutEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { FileSpreadsheet, SquarePen } from 'lucide-react';
import { api } from '../../contracts/api';
import type { TradeDetail, TradeSaveResult } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { InfoTip } from '../../components/ui/InfoTip';
import { clearAgentEntryDraft, clearEditTrade, peekAgentEntryDraft, peekEditTrade } from '../statistics/shared/handoff';
import type { AgentEntryDraft } from '../statistics/shared/handoff';
import { errorText, useApi } from '../statistics/shared/hooks';
import { isoToZoned } from '../statistics/shared/time';
import { ErrorBanner, Loading } from '../statistics/shared/ui';
import { CsvImport } from './CsvImport';
import { SavedCard } from './EntryParts';
import { ManualEntry } from './ManualEntry';
import type { EntrySeed } from './ManualEntry';
import '../statistics/shared/intraday.css';
import './entry.css';

type Tab = 'manual' | 'csv';
const tabs: { id: Tab; label: string; icon: typeof SquarePen }[] = [
  { id: 'manual', label: '手工极速录单', icon: SquarePen },
  { id: 'csv', label: '交割单 CSV 批量导入', icon: FileSpreadsheet },
];

function seedFrom(t: TradeDetail): EntrySeed {
  const zone = 'America/New_York';
  return {
    workbookId: t.workbook_id, symbol: t.raw_symbol || t.symbol, direction: t.direction, style: t.trade_style,
    mode: t.executions.length > 0 ? 'EXECUTIONS' : 'QUICK', zone,
    at: isoToZoned(t.closed_at ?? t.opened_at, zone).slice(0, 16), marketCycle: t.market_cycle, alwaysIn: t.always_in,
  };
}

const nowNY = () => isoToZoned(new Date().toISOString(), 'America/New_York').slice(0, 16);

/**
 * #agent pending order → a QUICK form seed. Prices stay as typed text; nothing is submitted until the user saves.
 * Stage-1 context (市场周期 / Always-In), the order type and the plan notes pre-fill their chips and fields.
 */
function seedFromAgent(draft: AgentEntryDraft, workbookId: string): EntrySeed {
  return {
    workbookId, symbol: draft.symbol, direction: draft.direction, style: 'SCALP', mode: 'QUICK', zone: 'America/New_York',
    at: nowNY(), marketCycle: draft.marketCycle ?? '', alwaysIn: draft.alwaysIn ?? '',
    ...(draft.entry ? { entry: draft.entry } : {}), ...(draft.stop ? { stop: draft.stop } : {}), ...(draft.target ? { target: draft.target } : {}),
    ...(draft.entryOrder ? { entryOrder: draft.entryOrder } : {}), ...(draft.notes ? { notes: draft.notes } : {}),
  };
}

export function EntryPage() {
  const { workbooks, workbookId, prefs, navigate, reloadWorkbooks, search, updateSearchParams } = useAppShell();
  // URL ?edit=<id> is the single source of truth for edit mode. The trade body is cached per id and
  // only counts while the URL still names it, so clearing ?edit (Cmd+K 新建交易, 放弃编辑, back
  // button) drops edit mode in the same render: no frame can PUT to the old trade.
  const editParam = new URLSearchParams(search).get('edit');
  const [tab, setTab] = useState<Tab>('manual');
  const [loaded, setLoaded] = useState<{ id: string; trade: TradeDetail } | null>(null);
  const editing = editParam && loaded?.id === editParam ? loaded.trade : null;
  const pendingEdit = editParam !== null && editing === null;
  const [editError, setEditError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ result: TradeSaveResult; edited: boolean } | null>(null);
  // Every new-trade form mount gets its own revision; `seed` pre-fills it after 「继续记下一笔」.
  const [fresh, setFresh] = useState<{ rev: number; seed: EntrySeed | null }>({ rev: 0, seed: null });
  const [agentSource, setAgentSource] = useState<string | null>(null);
  const instruments = useApi((signal) => api.listInstruments(signal), []);
  const redLines = useApi((signal) => api.getRedLines(signal), []);

  // Legacy sessionStorage handoff: move it into the URL once, before paint, then forget it.
  useLayoutEffect(() => {
    const legacy = peekEditTrade();
    if (!legacy) return;
    clearEditTrade();
    if (!new URLSearchParams(window.location.search).get('edit')) updateSearchParams({ edit: legacy });
  }, [updateSearchParams]);

  // One-shot #agent hand-off: pre-fill a new QUICK form, then forget it (edit mode wins and discards it).
  useLayoutEffect(() => {
    const draft = peekAgentEntryDraft();
    clearAgentEntryDraft();
    if (!draft || new URLSearchParams(window.location.search).get('edit')) return;
    setTab('manual');
    const safeDraft = prefs.zen_mode ? (() => { const { entry: _e, stop: _s, target: _t, notes: _n, ...rest } = draft; return rest; })() : draft;
    setFresh((f) => ({ rev: f.rev + 1, seed: seedFromAgent(safeDraft, workbookId ?? '') }));
    if (!prefs.zen_mode) setAgentSource(draft.source || draft.symbol);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Turning privacy mode ON after landing on #entry immediately purges stored/seeded Agent prices and notes.
  useEffect(() => {
    if (!prefs.zen_mode) return;
    clearAgentEntryDraft();
    setAgentSource(null);
    setFresh((f) => {
      if (!f.seed) return f;
      const { entry: _e, stop: _s, target: _t, notes: _n, ...rest } = f.seed;
      return { rev: f.rev, seed: rest };
    });
  }, [prefs.zen_mode]);

  useEffect(() => {
    if (!editParam) { setLoaded(null); return; }
    const controller = new AbortController();
    api.getTrade(editParam, controller.signal).then((trade) => {
      if (controller.signal.aborted) return;
      setLoaded({ id: editParam, trade }); setEditError(null); setTab('manual');
      // The next new-trade form (after Cmd+K 新建交易 / 放弃编辑) mounts blank under a fresh key.
      setFresh((f) => ({ rev: f.rev + 1, seed: null }));
    }, (e: unknown) => {
      if (controller.signal.aborted) return;
      updateSearchParams({ edit: null });
      setEditError(`无法载入待编辑交易：${errorText(e)}`);
    });
    // Aborts the in-flight read when ?edit changes or disappears.
    return () => controller.abort();
  }, [editParam, updateSearchParams]);

  const doneEditing = () => updateSearchParams({ edit: null });

  const onTabKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const next = tab === 'manual' ? 'csv' : 'manual';
    setTab(next);
    document.getElementById(`ix-tab-${next}`)?.focus();
  };
  const viewBatch = (batchId: string) => navigate('history', { params: { batch: batchId } });
  const openJournal = (t: TradeDetail) => navigate('journal', { date: t.trading_day, workbookId: t.workbook_id, params: { jview: 'day', trade: t.id } });
  const openHistory = (t: TradeDetail) => navigate('history', { workbookId: t.workbook_id, params: { expand: t.id } });
  const continueNext = (t: TradeDetail) => {
    setFresh((f) => ({ rev: f.rev + 1, seed: seedFrom(t) }));
    setSaved(null);
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.ix-entry input[inputmode="decimal"]')?.focus());
  };

  return (
    <section className="ix-page ix-entry-page" aria-labelledby="page-title">
      <header className="ix-head">
        <h1 id="page-title" aria-label={editing ? '编辑交易' : '交易录入'}>{editing ? '编辑交易' : '交易录入'} <InfoTip label="交易录入说明" content="手工极速录单（快速 / 分批成交）支持无限多图胶片，或从 IBKR、TradingView、Tradovate、NinjaTrader 交割单批量导入。金额由后端定点数精算落库。" /></h1>
      </header>

      <div className="ix-tabs" role="tablist" aria-label="录入方式" onKeyDown={onTabKey}>
        {tabs.map(({ id, label, icon: Icon }) => <button key={id} id={`ix-tab-${id}`} type="button" role="tab" aria-selected={tab === id}
          tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}><Icon size={16} aria-hidden="true" />{label}</button>)}
      </div>

      {editError && <ErrorBanner message={editError} />}
      {agentSource && !editing && <div className="ix-notice ix-agent-prefill" role="status" data-testid="entry-agent-prefill">
        已从「盘面 Agent」带入挂单草稿（{agentSource}）：请核对品种、方向与价位，成交后补填出场再保存，系统不会自动入库。
        <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" onClick={() => setAgentSource(null)}>知道了</button>
      </div>}
      {saved && tab === 'manual' && <SavedCard result={saved.result} edited={saved.edited} zen={prefs.zen_mode} onJournal={openJournal} onHistory={openHistory}
        onContinue={continueNext} onDismiss={() => setSaved(null)} />}
      {instruments.error && <ErrorBanner message={`品种表读取失败：${instruments.error}`} onRetry={instruments.reload} />}
      {redLines.error && <ErrorBanner message={`纪律红线读取失败，风控预警暂不可用：${redLines.error}`} onRetry={redLines.reload} />}
      {workbooks.length === 0 && <ErrorBanner message="尚未读取到工作表，录入需要先有工作表。" onRetry={reloadWorkbooks} />}

      <div role="tabpanel" aria-labelledby="ix-tab-manual" hidden={tab !== 'manual'}>
        {pendingEdit && <Loading label="正在读取待编辑交易…" />}
        {!pendingEdit && instruments.data && <ManualEntry key={editing ? `edit-${editing.id}` : `new-${fresh.rev}`} instruments={instruments.data} workbooks={workbooks} defaultWorkbookId={workbookId}
          zen={prefs.zen_mode} redLines={redLines.data} editing={editing} seed={editing ? null : fresh.seed}
          onDoneEditing={doneEditing} onSaved={(result, edited) => setSaved({ result, edited })} />}
        {!pendingEdit && !instruments.data && instruments.loading && <Loading label="正在读取品种表…" />}
      </div>
      <div role="tabpanel" aria-labelledby="ix-tab-csv" hidden={tab !== 'csv'}>
        {tab === 'csv' && <CsvImport workbooks={workbooks} defaultWorkbookId={workbookId} zen={prefs.zen_mode} onViewBatch={viewBatch} />}
      </div>
    </section>
  );
}
