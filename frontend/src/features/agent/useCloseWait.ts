import { useCallback, useEffect, useRef, useState } from 'react';
import type { KlineInterval } from '../../contracts/types';
import { CLOSE_POLL_LIMIT, CLOSE_POLL_MS, newBarClosed, secondsUntilBarCloses } from './barCloseWait';

/** The clock a wait is armed against; frozen with the submission scope so later page changes cannot move it. */
export interface WaitClock {
  /** Open time (unix s) of the forming bar, the countdown's phase anchor. */
  anchor: number | null; interval: KlineInterval; skewMs: number;
  /** Feed publication delay in seconds (`data_lag_seconds`); 0 for live / local data. */
  dataLagSeconds: number;
  latestClosed: number | null;
}

interface Args<S> extends WaitClock {
  /** Re-reads the cache for the frozen scope (fetching when the source is public); resolves the newest closed open time. */
  poll: (scope: S) => Promise<number | null>;
  onClosed: (scope: S) => void; onFail: (message: string) => void;
}
export type WaitState = 'countdown' | 'polling' | null;

/**
 * Wait-for-close: count down to the forming bar's close, then poll until a newer closed bar exists and fire
 * `onClosed` once. `arm(scope)` freezes the submission scope (symbol, interval, source, …) and its clock: polling
 * and the final launch only ever see that snapshot, never whatever the page shows meanwhile (history browsing).
 * Lives with the page; leaving #agent drops a pending wait (a started run keeps streaming).
 */
export function useCloseWait<S>(args: Args<S>) {
  const [waiting, setWaiting] = useState<WaitState>(null);
  const [now, setNow] = useState(() => Date.now());
  const deadline = useRef(0);
  const baseline = useRef<number | null>(null);
  const frozen = useRef<{ scope: S; clock: WaitClock } | null>(null);
  const ref = useRef(args);
  ref.current = args;

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (waiting === 'countdown' && now >= deadline.current) setWaiting('polling');
  }, [now, waiting]);

  useEffect(() => {
    if (waiting !== 'polling') return;
    const armed = frozen.current;
    if (!armed) { setWaiting(null); return; }
    let cancelled = false;
    void (async () => {
      for (let i = 0; i < CLOSE_POLL_LIMIT && !cancelled; i += 1) {
        try {
          const latest = await ref.current.poll(armed.scope);
          if (cancelled) return;
          if (newBarClosed(baseline.current, latest)) { setWaiting(null); frozen.current = null; ref.current.onClosed(armed.scope); return; }
        } catch (error) {
          if (cancelled) return;
          setWaiting(null);
          ref.current.onFail(`等待收盘时读取行情失败：${error instanceof Error ? error.message : String(error)}`);
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, CLOSE_POLL_MS));
      }
      if (!cancelled) { setWaiting(null); ref.current.onFail('收盘后 60 秒内仍未拉到新的已收盘 K 线（可能已休市或行情源延迟），已停止等待。'); }
    })();
    return () => { cancelled = true; };
  }, [waiting]);

  const arm = useCallback((scope: S) => {
    const { anchor, interval, skewMs, dataLagSeconds, latestClosed } = ref.current;
    const clock: WaitClock = { anchor, interval, skewMs, dataLagSeconds, latestClosed };
    frozen.current = { scope, clock };
    baseline.current = latestClosed;
    const secs = secondsUntilBarCloses(Date.now() + skewMs, anchor, interval, dataLagSeconds);
    deadline.current = Date.now() + (secs ?? 0) * 1000;
    setNow(Date.now());
    setWaiting(secs === null ? 'polling' : 'countdown');
  }, []);
  const cancel = useCallback(() => { frozen.current = null; setWaiting(null); }, []);

  // While waiting the countdown belongs to the frozen clock; idle, it follows the page's current scope.
  const clock = waiting !== null && frozen.current ? frozen.current.clock : args;
  const seconds = waiting === 'countdown'
    ? Math.max(0, Math.ceil((deadline.current - now) / 1000))
    : secondsUntilBarCloses(now + clock.skewMs, clock.anchor, clock.interval, clock.dataLagSeconds);
  return { waiting, seconds, arm, cancel, scope: waiting !== null ? frozen.current?.scope ?? null : null };
}
