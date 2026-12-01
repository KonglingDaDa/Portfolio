import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { api } from '../../../contracts/api';
import type { AssetClass, StockAccount, StockPrefs } from '../../../contracts/types';
import { errorText, isAbort } from './format';

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  /** Previous successful payload remains visible while the next request is pending. */
  stale?: boolean;
  /** Key of the successful payload; retained unchanged while a replacement is pending. */
  dataKey: string | null;
  reload: () => void;
}

/** Loads `fetcher` whenever `key` changes; aborts stale requests so results never race. */
export function useLoader<T>(key: string, fetcher: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ key: string; revision: number; dataKey: string | null; data: T | null; error: string | null; loading: boolean }>({ key, revision: 0, dataKey: null, data: null, error: null, loading: true });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState((prev) => ({ key, revision, dataKey: prev.dataKey, data: prev.data, error: null, loading: true }));
    fetcher(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ key, revision, dataKey: data === null ? null : key, data, error: null, loading: false }); },
      (error: unknown) => {
        if (controller.signal.aborted || isAbort(error)) return;
        setState({ key, revision, dataKey: null, data: null, error: errorText(error), loading: false });
      },
    );
    return () => controller.abort();
    // The key captures every input of fetcher; fetcher identity changes each render by design.
  }, [key, revision]);
  const reload = useCallback(() => setRevision((v) => v + 1), []);
  const pending = state.key !== key || state.revision !== revision;
  const loading = pending || state.loading;
  return { data: state.data, dataKey: state.dataKey, error: pending ? null : state.error, loading, stale: loading && state.data !== null, reload };
}

// ---- Shared stock account store (survives page switches inside the stock section) ----

const storageKey = 'portfolio.stocks.account';
interface AccountState { accounts: StockAccount[]; loaded: boolean; error: string | null; selected: string }
let accountState: AccountState = { accounts: [], loaded: false, error: null, selected: readStored() };
const listeners = new Set<() => void>();
let inflight: AbortController | null = null;

function readStored(): string {
  try { return window.localStorage.getItem(storageKey) ?? ''; } catch { return ''; }
}
function emit(next: Partial<AccountState>) {
  accountState = { ...accountState, ...next };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function reloadStockAccounts() {
  inflight?.abort();
  const controller = new AbortController();
  inflight = controller;
  api.listStockAccounts(controller.signal).then((accounts) => {
    if (controller.signal.aborted) return;
    const selected = accountState.selected && !accounts.some((a) => a.id === accountState.selected) ? '' : accountState.selected;
    emit({ accounts, loaded: true, error: null, selected });
  }, (error: unknown) => {
    if (!controller.signal.aborted && !isAbort(error)) emit({ loaded: true, error: `无法读取股票账户：${errorText(error)}` });
  });
}

export function selectStockAccount(id: string) {
  try { window.localStorage.setItem(storageKey, id); } catch { /* storage may be disabled; selection stays in memory */ }
  emit({ selected: id });
}

/** `selected === ''` means "all unarchived accounts merged". */
export function useStockAccounts() {
  const state = useSyncExternalStore(subscribe, () => accountState);
  useEffect(() => {
    if (!accountState.loaded && !inflight) reloadStockAccounts();
  }, []);
  return state;
}

/** The account new activities default to: the selected one, else the first open account. */
export function writableAccount(state: AccountState): StockAccount | undefined {
  const open = state.accounts.filter((a) => !a.is_archived);
  return open.find((a) => a.id === state.selected) ?? open[0];
}

/** Asset class per symbol from the instruments table (ETF vs STOCK grouping). */
export function useAssetClasses(): Map<string, AssetClass> {
  const instruments = useLoader('instruments', (signal) => api.listInstruments(signal));
  return useMemo(() => new Map((instruments.data ?? []).map((i) => [i.symbol, i.asset_class])), [instruments.data]);
}

// ---- Ledger revision: every write bumps it, every stock loader keys on it ----

let ledgerRevision = 0;
const revisionListeners = new Set<() => void>();
function subscribeRevision(listener: () => void) {
  revisionListeners.add(listener);
  return () => revisionListeners.delete(listener);
}

/** Call after any successful ledger, quote or plan write so all four stock pages refetch. */
export function bumpStockRevision() {
  ledgerRevision += 1;
  for (const listener of revisionListeners) listener();
}

export function useStockRevision(): number {
  return useSyncExternalStore(subscribeRevision, () => ledgerRevision);
}

// ---- Stock preferences (thresholds, benchmark) shared by pages and the settings tab ----

interface PrefsState { data: StockPrefs | null; error: string | null; loaded: boolean }
let prefsState: PrefsState = { data: null, error: null, loaded: false };
const prefsListeners = new Set<() => void>();
let prefsInflight: AbortController | null = null;
function subscribePrefs(listener: () => void) {
  prefsListeners.add(listener);
  return () => prefsListeners.delete(listener);
}
function emitPrefs(next: PrefsState) {
  prefsState = next;
  for (const listener of prefsListeners) listener();
}

export function reloadStockPrefs() {
  prefsInflight?.abort();
  const controller = new AbortController();
  prefsInflight = controller;
  api.getStockPrefs(controller.signal).then((data) => {
    if (!controller.signal.aborted) emitPrefs({ data, error: null, loaded: true });
  }, (error: unknown) => {
    if (!controller.signal.aborted && !isAbort(error)) emitPrefs({ data: prefsState.data, error: `无法读取股票组合偏好：${errorText(error)}`, loaded: true });
  });
}

/** Publishes a saved value without a round trip (the settings tab calls this after PUT). */
export function publishStockPrefs(data: StockPrefs) {
  emitPrefs({ data, error: null, loaded: true });
}

export function useStockPrefs(): PrefsState {
  const state = useSyncExternalStore(subscribePrefs, () => prefsState);
  useEffect(() => {
    if (!prefsState.loaded && !prefsInflight) reloadStockPrefs();
  }, []);
  return state;
}

export interface Thresholds {
  concentration: number | null; etfConcentration: number | null; stopAlert: number; targetAlert: number;
  cashLow: number; cashHigh: number; benchmark: 'SPY' | 'QQQ'; riskFree: number;
}

/** Numeric thresholds with the documented defaults while preferences are loading. */
export function thresholdsOf(prefs: StockPrefs | null): Thresholds {
  const n = (v: string | null | undefined, fallback: number | null) => (v == null ? fallback : Number.isFinite(Number(v)) ? Number(v) : fallback);
  return {
    concentration: prefs ? n(prefs.concentration_pct, null) : 15,
    etfConcentration: prefs ? n(prefs.etf_concentration_pct, null) : 40,
    stopAlert: n(prefs?.stop_alert_pct, 5) ?? 5,
    targetAlert: n(prefs?.target_alert_pct, 3) ?? 3,
    cashLow: n(prefs?.cash_band_low_pct, 10) ?? 10,
    cashHigh: n(prefs?.cash_band_high_pct, 25) ?? 25,
    benchmark: prefs?.benchmark === 'QQQ' ? 'QQQ' : 'SPY',
    riskFree: n(prefs?.risk_free_pct, 4) ?? 4,
  };
}
