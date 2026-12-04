import { useCallback, useEffect, useRef, useState } from 'react';
import type { KlineInterval } from '../../contracts/types';
import { CLOSE_POLL_LIMIT, CLOSE_POLL_MS, newBarClosed, secondsUntilBarCloses } from './barCloseWait';

interface Args {
  /** Open time (unix s) of the forming bar, the countdown's phase anchor. */
  anchor: number | null; interval: KlineInterval; skewMs: number;
  latestClosed: number | null;
  /** Re-reads the cache (fetching when the source is public); resolves the newest closed bar open time. */
  poll: () => Promise<number | null>;
  onClosed: () => void; onFail: (message: string) => void;
}
export type WaitState = 'countdown' | 'polling' | null;

/**
 * Wait-for-close: count down to the forming bar's close, then poll until a newer closed bar exists and fire
 * `onClosed` once. Lives with the page; leaving #agent drops a pending wait (a started run keeps streaming).
 */
export function useCloseWait(args: Args) {
  const [waiting, setWaiting] = useState<WaitState>(null);
  const [now, setNow] = useState(() => Date.now());
  const deadline = useRef(0);
  const baseline = useRef<number | null>(null);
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
    let cancelled = false;
    void (async () => {
      for (let i = 0; i < CLOSE_POLL_LIMIT && !cancelled; i += 1) {
        try {
          const latest = await ref.current.poll();
          if (cancelled) return;
          if (newBarClosed(baseline.current, latest)) { setWaiting(null); ref.current.onClosed(); return; }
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

  const arm = useCallback(() => {
    const { anchor, interval, skewMs, latestClosed } = ref.current;
    baseline.current = latestClosed;
    const secs = secondsUntilBarCloses(Date.now() + skewMs, anchor, interval);
    deadline.current = Date.now() + (secs ?? 0) * 1000;
    setNow(Date.now());
    setWaiting(secs === null ? 'polling' : 'countdown');
  }, []);
  const cancel = useCallback(() => setWaiting(null), []);

  const seconds = waiting === 'countdown'
    ? Math.max(0, Math.ceil((deadline.current - now) / 1000))
    : secondsUntilBarCloses(now + args.skewMs, args.anchor, args.interval);
  return { waiting, seconds, arm, cancel };
}
