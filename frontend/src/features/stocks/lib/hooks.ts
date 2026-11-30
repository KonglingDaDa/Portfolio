import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { api } from '../../../contracts/api';
import type { StockAccount } from '../../../contracts/types';
import { errorText, isAbort } from './format';

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/** Loads `fetcher` whenever `key` changes; aborts stale requests so results never race. */
export function useLoader<T>(key: string, fetcher: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null; loading: boolean }>({ key, data: null, error: null, loading: true });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState((prev) => ({ key, data: prev.key === key ? prev.data : null, error: null, loading: true }));
    fetcher(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ key, data, error: null, loading: false }); },
      (error: unknown) => {
        if (controller.signal.aborted || isAbort(error)) return;
        setState({ key, data: null, error: errorText(error), loading: false });
      },
    );
    return () => controller.abort();
    // The key captures every input of fetcher; fetcher identity changes each render by design.
  }, [key, revision]);
  const reload = useCallback(() => setRevision((v) => v + 1), []);
  if (state.key !== key) return { data: null, error: null, loading: true, reload };
  return { data: state.data, error: state.error, loading: state.loading, reload };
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
