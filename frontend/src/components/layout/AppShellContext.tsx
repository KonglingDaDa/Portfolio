import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { ReactNode } from 'react';
import { api } from '../../contracts/api';
import type { AppPrefs, AppPrefsPatch, Workbook } from '../../contracts/types';
import { startUpdateSync } from '../../features/settings/updateStore';
import { allPages, stockPages } from './navigation';
import type { PageID } from './navigation';
export { formatMoney } from './formatMoney';

const defaults: AppPrefs = { theme: 'light', unit: '$', show_stocks_section: true, zen_mode: false };
const dayPattern = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

const EPHEMERAL_PARAMS = [
  'trade', 'drawer', 'edit', 'expand', 'focus',
  'from', 'to', 'sym', 'dir', 'style', 'grade', 'adh',
  'setup', 'mistake', 'cycle', 'session', 'weekday', 'hold',
  'tilt', 'excursion', 'missing_r', 'batch', 'q',
] as const;

const HASH_ALIASES: Record<string, PageID> = {
  '#stocks-positions': 'stocks-holdings',
  '#stocks-ledger': 'stocks-activities',
};

function resolvePage(hash: string): PageID {
  if (HASH_ALIASES[hash]) return HASH_ALIASES[hash];
  return allPages.find((entry) => `#${entry.id}` === hash)?.id ?? 'statistics';
}

export function todayET() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

const LOCATION_EVENT = 'portfolio:location';
const readLocationSnapshot = () => `${window.location.search}${window.location.hash}`;
function subscribeLocation(listener: () => void) {
  window.addEventListener('hashchange', listener);
  window.addEventListener('popstate', listener);
  window.addEventListener(LOCATION_EVENT, listener);
  return () => {
    window.removeEventListener('hashchange', listener);
    window.removeEventListener('popstate', listener);
    window.removeEventListener(LOCATION_EVENT, listener);
  };
}

export function notifyLocationChange() {
  window.dispatchEvent(new Event(LOCATION_EVENT));
}

export type RouteParamValue = string | number | boolean | null | undefined;
export interface NavigateOptions {
  date?: string;
  workbookId?: string | null;
  params?: Record<string, RouteParamValue>;
  preserveParams?: boolean;
}

interface ShellState {
  page: PageID;
  search: string;
  navigate: (page: PageID, options?: NavigateOptions) => void;
  updateSearchParams: (patch: Record<string, RouteParamValue>, replace?: boolean) => void;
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

function runWithViewTransition(apply: () => void, after?: () => void) {
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> };
  };
  if (reduced || typeof doc.startViewTransition !== 'function') {
    apply();
    after?.();
    return;
  }
  const transition = doc.startViewTransition(() => {
    flushSync(apply);
  });
  if (after) void transition.finished.finally(after);
}

export function AppShellProvider({ children }: { children: ReactNode }) {
  useSyncExternalStore(subscribeLocation, readLocationSnapshot);
  const hash = window.location.hash;
  const search = window.location.search;
  const requested = resolvePage(hash);
  const [prefs, setPrefs] = useState(defaults);
  const [prefsReady, setPrefsReady] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const savingRef = useRef(false);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [workbookError, setWorkbookError] = useState<string | null>(null);
  const [workbooks, setWorkbooks] = useState<Workbook[]>([]);
  const [workbookRevision, setWorkbookRevision] = useState(0);
  const [prefsRevision, setPrefsRevision] = useState(0);
  // `?wb` and `?date` are the single source of truth for the selected workbook and day. Reading them
  // from the subscribed location (not a useState copy) keeps back / forward (popstate), navigate()
  // and the setters in lockstep with the URL.
  const urlParams = new URLSearchParams(search);
  const wbParam = urlParams.get('wb')?.trim() ?? '';
  const selectedWorkbookId = wbParam !== '' ? wbParam : null;
  const dateParam = urlParams.get('date');
  const date = dateParam && isValidDate(dateParam) ? dateParam : todayET();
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

  // Self-update status for the sidebar badge: silent and low-frequency; an engine without the
  // updater API (404 / 501) or an unreachable one simply reads as "no update".
  useEffect(() => startUpdateSync(), []);

  const setWorkbookId = useCallback((id: string | null) => {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('wb', id);
    else url.searchParams.delete('wb');
    window.history.replaceState(null, '', url);
    notifyLocationChange();
  }, []);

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
    const url = new URL(window.location.href);
    url.searchParams.set('date', value);
    window.history.replaceState(null, '', url);
    notifyLocationChange();
  }, []);

  const setMonth = useCallback((value: string) => {
    if (monthPattern.test(value)) setDate(`${value}-01`);
  }, [setDate]);

  const updateSearchParams = useCallback((patch: Record<string, RouteParamValue>, replace = true) => {
    const url = new URL(window.location.href);
    for (const [key, val] of Object.entries(patch)) {
      if (val === null || val === undefined || val === '') url.searchParams.delete(key);
      else url.searchParams.set(key, String(val));
    }
    if (replace) window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
    notifyLocationChange();
  }, []);

  const navigate = useCallback((targetPage: PageID, options?: NavigateOptions) => {
    const url = new URL(window.location.href);
    const changingPage = resolvePage(url.hash) !== targetPage;
    if (!options?.preserveParams) {
      for (const key of EPHEMERAL_PARAMS) url.searchParams.delete(key);
    }
    if (options?.date && isValidDate(options.date)) {
      url.searchParams.set('date', options.date);
      if (targetPage === 'journal' && options.params?.jview === undefined) {
        url.searchParams.set('jview', 'day');
      }
    }
    if (options?.workbookId !== undefined) {
      if (options.workbookId) url.searchParams.set('wb', options.workbookId);
      else url.searchParams.delete('wb');
    }
    if (options?.params) {
      for (const [key, val] of Object.entries(options.params)) {
        if (val === null || val === undefined || val === '') url.searchParams.delete(key);
        else url.searchParams.set(key, String(val));
      }
    }
    url.hash = targetPage;

    const commit = () => {
      window.history.pushState(null, '', url);
      notifyLocationChange();
    };
    const focusMain = changingPage
      ? () => {
          const heading = document.querySelector<HTMLElement>('.main h1, .main [data-page-focus]');
          if (heading) {
            if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
            heading.focus({ preventScroll: true });
          }
        }
      : undefined;

    if (changingPage) runWithViewTransition(commit, focusMain);
    else commit();
  }, []);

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
    search,
    navigate,
    updateSearchParams,
    prefs, prefsReady, savingPrefs, updatePrefs,
    workbooks, reloadWorkbooks, workbookId, setWorkbookId,
    month, setMonth, date, setDate, focusMode, setFocusMode,
    error: prefsError ?? workbookError, retry,
  };
  return <AppShellContext.Provider value={state}>{children}</AppShellContext.Provider>;
}

export function isValidDate(value: string) {
  if (!dayPattern.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function useAppShell() {
  const shell = useContext(AppShellContext);
  if (!shell) throw new Error('useAppShell must be used inside AppShellProvider');
  return shell;
}
