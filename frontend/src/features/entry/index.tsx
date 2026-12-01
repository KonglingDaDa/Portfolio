import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { FileSpreadsheet, SquarePen } from 'lucide-react';
import { api } from '../../contracts/api';
import type { TradeDetail, TradeSaveResult } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { clearEditTrade, peekEditTrade } from '../statistics/shared/handoff';
import { errorText, useApi } from '../statistics/shared/hooks';
import { isoToZoned } from '../statistics/shared/time';
import { ErrorBanner, Loading, PageHead } from '../statistics/shared/ui';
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

export function EntryPage() {
  const { workbooks, workbookId, prefs, navigate, reloadWorkbooks, search, updateSearchParams } = useAppShell();
  const editParam = new URLSearchParams(search).get('edit');
  const [tab, setTab] = useState<Tab>('manual');
  const [editing, setEditing] = useState<TradeDetail | null>(null);
  // URL ?edit=<id> is the contract; the sessionStorage handoff stays for older callers.
  const [pendingEdit, setPendingEdit] = useState<string | null>(() => editParam ?? peekEditTrade());
  const [editError, setEditError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ result: TradeSaveResult; edited: boolean } | null>(null);
  const [seed, setSeed] = useState<{ value: EntrySeed; rev: number } | null>(null);
  const instruments = useApi((signal) => api.listInstruments(signal), []);
  const redLines = useApi((signal) => api.getRedLines(signal), []);

  useEffect(() => {
    if (editParam && editParam !== editing?.id) setPendingEdit(editParam);
  }, [editParam, editing?.id]);

  useEffect(() => {
    if (!pendingEdit) return;
    const controller = new AbortController();
    api.getTrade(pendingEdit, controller.signal).then((trade) => {
      if (controller.signal.aborted) return;
      clearEditTrade(); setEditing(trade); setPendingEdit(null); setEditError(null); setTab('manual');
    }, (e: unknown) => {
      if (controller.signal.aborted) return;
      clearEditTrade(); setPendingEdit(null);
      updateSearchParams({ edit: null });
      setEditError(`无法载入待编辑交易：${errorText(e)}`);
    });
    return () => controller.abort();
  }, [pendingEdit, updateSearchParams]);

  const doneEditing = () => {
    setEditing(null);
    if (editParam) updateSearchParams({ edit: null });
  };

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
    setSeed((s) => ({ value: seedFrom(t), rev: (s?.rev ?? 0) + 1 }));
    setSaved(null);
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.ix-entry input[inputmode="decimal"]')?.focus());
  };

  return (
    <section className="ix-page ix-entry-page" aria-labelledby="page-title">
      <PageHead title={editing ? '编辑交易' : '交易录入'}
        description="手工极速录单（快速 / 分批成交）支持无限多图胶片，或从 IBKR、TradingView、Tradovate、NinjaTrader 交割单批量导入。金额由后端定点数精算落库。" />

      <div className="ix-tabs" role="tablist" aria-label="录入方式" onKeyDown={onTabKey}>
        {tabs.map(({ id, label, icon: Icon }) => <button key={id} id={`ix-tab-${id}`} type="button" role="tab" aria-selected={tab === id}
          tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}><Icon size={16} aria-hidden="true" />{label}</button>)}
      </div>

      {editError && <ErrorBanner message={editError} />}
      {saved && tab === 'manual' && <SavedCard result={saved.result} edited={saved.edited} zen={prefs.zen_mode} onJournal={openJournal} onHistory={openHistory}
        onContinue={continueNext} onDismiss={() => setSaved(null)} />}
      {instruments.error && <ErrorBanner message={`品种表读取失败：${instruments.error}`} onRetry={instruments.reload} />}
      {redLines.error && <ErrorBanner message={`纪律红线读取失败，风控预警暂不可用：${redLines.error}`} onRetry={redLines.reload} />}
      {workbooks.length === 0 && <ErrorBanner message="尚未读取到工作表，录入需要先有工作表。" onRetry={reloadWorkbooks} />}

      <div role="tabpanel" aria-labelledby="ix-tab-manual" hidden={tab !== 'manual'}>
        {pendingEdit ? <Loading label="正在读取待编辑交易…" /> : instruments.data
          ? <ManualEntry key={editing?.id ?? `new-${seed?.rev ?? 0}`} instruments={instruments.data} workbooks={workbooks} defaultWorkbookId={workbookId}
            zen={prefs.zen_mode} redLines={redLines.data} editing={editing} seed={editing ? null : seed?.value ?? null}
            onDoneEditing={doneEditing} onSaved={(result, edited) => setSaved({ result, edited })} />
          : instruments.loading && <Loading label="正在读取品种表…" />}
      </div>
      <div role="tabpanel" aria-labelledby="ix-tab-csv" hidden={tab !== 'csv'}>
        {tab === 'csv' && <CsvImport workbooks={workbooks} defaultWorkbookId={workbookId} zen={prefs.zen_mode} onViewBatch={viewBatch} />}
      </div>
    </section>
  );
}
