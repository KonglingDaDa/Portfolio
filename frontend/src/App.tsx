import { AppLayout } from './components/layout/AppLayout';
import { AppShellProvider, useAppShell } from './components/layout/AppShellContext';
import { StatisticsPage } from './features/statistics';
import { EntryPage } from './features/entry';
import { AgentPage } from './features/agent';
import { JournalPage } from './features/journal';
import { AnalyticsPage } from './features/analytics';
import { HistoryPage } from './features/history';
import { StockOverviewPage, StockHoldingsPage, StockPerformancePage, StockActivitiesPage } from './features/stocks';
import { SettingsPage } from './features/settings';

const pages = {
  statistics: StatisticsPage,
  agent: AgentPage,
  entry: EntryPage,
  journal: JournalPage,
  analytics: AnalyticsPage,
  history: HistoryPage,
  'stocks-overview': StockOverviewPage,
  'stocks-holdings': StockHoldingsPage,
  'stocks-performance': StockPerformancePage,
  'stocks-activities': StockActivitiesPage,
  settings: SettingsPage,
};

function Workspace() {
  const { page, prefsReady, error } = useAppShell();
  // Wait for saved privacy preferences before mounting pages with ledger amounts.
  if (!prefsReady) {
    return <AppLayout><p role="status">{error ? '界面设置未就绪' : '正在读取界面设置…'}</p></AppLayout>;
  }
  const Page = pages[page];
  return <AppLayout><Page /></AppLayout>;
}

export function App() {
  return <AppShellProvider><Workspace /></AppShellProvider>;
}
