import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, isAbort } from '../lib/format';
import type { AuditState, AuditView } from './AuditReport';

/**
 * One-shot AI audit runner. `key` identifies the inputs of the current page filter; a
 * finished report whose key no longer matches is shown as stale instead of being dropped,
 * so switching filters never silently discards a slow model answer.
 */
export function useAudit<T>(key: string, fetcher: (signal: AbortSignal) => Promise<T>, toView: (data: T) => AuditView) {
  const [run, setRun] = useState<{ key: string; state: AuditState } | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const start = useCallback(() => {
    controller.current?.abort();
    const ctrl = new AbortController();
    controller.current = ctrl;
    setRun({ key, state: { status: 'loading' } });
    fetcher(ctrl.signal).then(
      (data) => { if (!ctrl.signal.aborted) setRun({ key, state: { status: 'done', view: toView(data), stale: false } }); },
      (error: unknown) => {
        if (ctrl.signal.aborted || isAbort(error)) return;
        setRun({ key, state: { status: 'error', message: `体检失败：${errorText(error)}` } });
      },
    );
    // fetcher/toView are recreated each render; the key captures their inputs.
  }, [key]);

  const close = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setRun(null);
  }, []);

  const state: AuditState | null = run === null ? null
    : run.state.status === 'done' ? { ...run.state, stale: run.key !== key } : run.state;
  return { state, start, close, open: run !== null };
}
