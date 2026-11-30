import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { FileSpreadsheet, SquarePen } from 'lucide-react';
import { api } from '../../contracts/api';
import type { TradeDetail, TradeSaveResult } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { clearEditTrade, peekEditTrade, setHistoryPreset } from '../statistics/shared/handoff';
import { errorText, useApi } from '../statistics/shared/hooks';
import { ErrorBanner, Loading, PageHead } from '../statistics/shared/ui';
import { CsvImport } from './CsvImport';
import { ManualEntry, SavedCard } from './ManualEntry';
import '../statistics/shared/intraday.css';
import './entry.css';

type Tab = 'manual' | 'csv';
const tabs: { id: Tab; label: string; icon: typeof SquarePen }[] = [
  { id: 'manual', label: '手工极速录单', icon: SquarePen },
  { id: 'csv', label: '交割单 CSV 批量导入', icon: FileSpreadsheet },
];

export function EntryPage() {
  const { workbooks, workbookId, prefs, navigate, reloadWorkbooks } = useAppShell();
  const [tab, setTab] = useState<Tab>('manual');
  const [editing, setEditing] = useState<TradeDetail | null>(null);
  const [pendingEdit, setPendingEdit] = useState(peekEditTrade);
  const [editError, setEditError] = useState<string | null>(null);
  const [saved, setSaved] = useState<TradeSaveResult | null>(null);
  const instruments = useApi((signal) => api.listInstruments(signal), []);

  useEffect(() => {
    if (!pendingEdit) return;
    const controller = new AbortController();
    api.getTrade(pendingEdit, controller.signal).then((trade) => {
      if (controller.signal.aborted) return;
      clearEditTrade(); setEditing(trade); setPendingEdit(null);
    }, (e: unknown) => {
      if (controller.signal.aborted) return;
      clearEditTrade(); setPendingEdit(null);
      setEditError(`无法载入待编辑交易：${errorText(e)}`);
    });
    return () => controller.abort();
  }, [pendingEdit]);

  const onTabKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const next = tab === 'manual' ? 'csv' : 'manual';
    setTab(next);
    document.getElementById(`ix-tab-${next}`)?.focus();
  };
  const openDay = (day: string) => navigate('journal', { date: day, ...(workbookId ? { workbookId } : {}) });
  const viewBatch = (batchId: string) => { setHistoryPreset({ batchId }); navigate('history'); };

  return (
    <section className="ix-page ix-entry-page" aria-labelledby="page-title">
      <PageHead eyebrow="日内交易 / ENTRY" title={editing ? '编辑交易' : '交易录入'}
        description="手工极速录单（快速 / 分批成交），或从 IBKR、TradingView、Tradovate、NinjaTrader 交割单批量导入。金额由后端定点数精算落库。" />

      <div className="ix-tabs" role="tablist" aria-label="录入方式" onKeyDown={onTabKey}>
        {tabs.map(({ id, label, icon: Icon }) => <button key={id} id={`ix-tab-${id}`} type="button" role="tab" aria-selected={tab === id}
          tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}><Icon size={16} aria-hidden="true" />{label}</button>)}
      </div>

      {editError && <ErrorBanner message={editError} />}
      {saved && tab === 'manual' && <SavedCard result={saved} zen={prefs.zen_mode} onOpenDay={openDay} onHistory={() => navigate('history')} />}
      {instruments.error && <ErrorBanner message={`品种表读取失败：${instruments.error}`} onRetry={instruments.reload} />}
      {workbooks.length === 0 && <ErrorBanner message="尚未读取到工作表，录入需要先有工作表。" onRetry={reloadWorkbooks} />}

      <div role="tabpanel" aria-labelledby="ix-tab-manual" hidden={tab !== 'manual'}>
        {pendingEdit ? <Loading label="正在读取待编辑交易…" /> : instruments.data ? <ManualEntry key={editing?.id ?? "new"} instruments={instruments.data} workbooks={workbooks} defaultWorkbookId={workbookId} zen={prefs.zen_mode}
          editing={editing} onDoneEditing={() => setEditing(null)} onSaved={setSaved} /> : instruments.loading && <Loading label="正在读取品种表…" />}
      </div>
      <div role="tabpanel" aria-labelledby="ix-tab-csv" hidden={tab !== 'csv'}>
        {tab === 'csv' && <CsvImport workbooks={workbooks} defaultWorkbookId={workbookId} zen={prefs.zen_mode} onViewBatch={viewBatch} />}
      </div>
    </section>
  );
}
