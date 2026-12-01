import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { api } from '../../contracts/api';
import type { AppPrefs, AppPrefsPatch, Workbook } from '../../contracts/types';
import { allPages, stockPages } from './navigation';
import type { PageID } from './navigation';
export { formatMoney } from './formatMoney';

const defaults: AppPrefs = { theme: 'light', unit: '$', show_stocks_section: true, zen_mode: false };
const dayPattern = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

function todayET() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

const readHash = () => window.location.hash;
function subscribeHash(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

interface NavigateOptions { date?: string; workbookId?: string }
interface ShellState {
  page: PageID;
  navigate: (page: PageID, options?: NavigateOptions) => void;
  prefs: AppPrefs;
  prefsReady: boolean;
  savingPrefs: boolean;
  updatePrefs: (patch: AppPrefsPatch) => Promise<boolean>;
  workbooks: Workbook[];
  reloadWorkbooks: () => void;
  workbookId: string | null;
  setWorkbookId: (id: string | null) => void;
  month: string;
  setMonth: (month: string) => void;
  date: string;
  setDate: (date: string) => void;
  focusMode: boolean;
  setFocusMode: (enabled: boolean) => void;
  error: string | null;
  retry: () => void;
}

const AppShellContext = createContext<ShellState | null>(null);
const errorMessage = (error: unknown) => error instanceof Error ? error.message : '未知错误';

export function AppShellProvider({ children }: { children: ReactNode }) {
  const hash = useSyncExternalStore(subscribeHash, readHash);
  const requested = allPages.find((entry) => `#${entry.id}` === hash)?.id ?? 'statistics';
  const [prefs, setPrefs] = useState(defaults);
  const [prefsReady, setPrefsReady] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const savingRef = useRef(false);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [workbookError, setWorkbookError] = useState<string | null>(null);
  const [workbooks, setWorkbooks] = useState<Workbook[]>([]);
  const [workbookRevision, setWorkbookRevision] = useState(0);
  const [prefsRevision, setPrefsRevision] = useState(0);
  const [selectedWorkbookId, setWorkbookId] = useState<string | null>(null);
  const [date, setSelectedDate] = useState(() => {
    const initial = new URLSearchParams(window.location.search).get('date');
    return initial && isValidDate(initial) ? initial : todayET();
  });
  const month = date.slice(0, 7);
  const [focusMode, setFocusMode] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void api.getAppPrefs(controller.signal).then((result) => {
      setPrefs(result);
      setPrefsError(null);
      setPrefsReady(true);
    }, (error: unknown) => {
      if (!controller.signal.aborted) setPrefsError(`无法读取界面设置：${errorMessage(error)}`);
    });
    return () => controller.abort();
  }, [prefsRevision]);

  useEffect(() => {
    const controller = new AbortController();
    void api.listWorkbooks(controller.signal).then((result) => {
      setWorkbooks(result);
      setWorkbookError(null);
    }, (error: unknown) => {
      if (!controller.signal.aborted) setWorkbookError(`无法读取工作表：${errorMessage(error)}`);
    });
    return () => controller.abort();
  }, [workbookRevision]);

  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', prefs.theme);
  }, [prefs.theme]);

  const updatePrefs = useCallback(async (patch: AppPrefsPatch) => {
    if (!prefsReady || savingRef.current) return false;
    savingRef.current = true;
    setSavingPrefs(true);
    try {
      setPrefs(await api.updateAppPrefs(patch));
      setPrefsError(null);
      return true;
    } catch (error) {
      setPrefsError(`无法保存界面设置：${errorMessage(error)}`);
      return false;
    } finally {
      savingRef.current = false;
      setSavingPrefs(false);
    }
  }, [prefsReady]);

  const setDate = useCallback((value: string) => {
    if (!isValidDate(value)) return;
    setSelectedDate(value);
    const url = new URL(window.location.href);
    url.searchParams.set('date', value);
    window.history.replaceState(null, '', url);
  }, []);
  const setMonth = useCallback((value: string) => {
    if (monthPattern.test(value)) setDate(`${value}-01`);
  }, [setDate]);
  const navigate = useCallback((page: PageID, options?: NavigateOptions) => {
    if (options?.date) {
      setDate(options.date);
      if (page === 'journal') {
        const url = new URL(window.location.href);
        url.searchParams.set('jview', 'day');
        window.history.replaceState(null, '', url);
      }
    }
    if (options?.workbookId !== undefined) setWorkbookId(options.workbookId);
    window.location.hash = page;
  }, [setDate]);
  const reloadWorkbooks = useCallback(() => setWorkbookRevision((v) => v + 1), []);
  const retry = useCallback(() => {
    setPrefsReady(false);
    setPrefsRevision((v) => v + 1);
    reloadWorkbooks();
  }, [reloadWorkbooks]);

  const hiddenStockPage = !prefs.show_stocks_section && stockPages.some((entry) => entry.id === requested);
  const workbookId = workbooks.some((workbook) => workbook.id === selectedWorkbookId && !workbook.is_archived) ? selectedWorkbookId : null;
  const state: ShellState = {
    page: hiddenStockPage ? 'statistics' : requested,
    navigate, prefs, prefsReady, savingPrefs, updatePrefs,
    workbooks, reloadWorkbooks, workbookId, setWorkbookId,
    month, setMonth, date, setDate, focusMode, setFocusMode,
    error: prefsError ?? workbookError, retry,
  };
  return <AppShellContext.Provider value={state}>{children}</AppShellContext.Provider>;
}

function isValidDate(value: string) {
  if (!dayPattern.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function useAppShell() {
  const shell = useContext(AppShellContext);
  if (!shell) throw new Error('useAppShell must be used inside AppShellProvider');
  return shell;
}
