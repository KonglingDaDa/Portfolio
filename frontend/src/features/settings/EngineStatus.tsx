import { useEffect, useState } from 'react';
import { api } from '../../contracts/api';

const SLOTS = 24;
const EVERY_MS = 5000;

interface Probe { ok: boolean; ms: number }

/**
 * Local engine telemetry in the ascii.rest uptime-bar style: the real /health
 * probe every 5 s while this panel is open, newest cell on the right.
 */
export function EngineStatus() {
  const [probes, setProbes] = useState<Probe[]>([]);
  const [version, setVersion] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const probe = async () => {
      const started = performance.now();
      try {
        const health = await api.getHealth(controller.signal);
        if (!alive) return;
        setVersion(health.api_version);
        setProbes((list) => [...list, { ok: health.status === 'ok', ms: performance.now() - started }].slice(-SLOTS));
      } catch {
        if (alive && !controller.signal.aborted) setProbes((list) => [...list, { ok: false, ms: performance.now() - started }].slice(-SLOTS));
      }
    };
    void probe();
    const id = window.setInterval(() => void probe(), EVERY_MS);
    return () => { alive = false; controller.abort(); window.clearInterval(id); };
  }, []);
  const last = probes.at(-1);
  const up = probes.filter((p) => p.ok).length;
  const state = !last ? 'probing' : last.ok ? 'online' : 'offline';
  return (
    <div className="st-engine" role="status" aria-live="polite">
      <p className="st-engine-head">
        <span className={`st-engine-state is-${state}`}><i aria-hidden="true" />{state === 'online' ? 'LOCAL ENGINE ONLINE' : state === 'offline' ? 'LOCAL ENGINE UNREACHABLE' : 'PROBING'}</span>
        <span>API v{version ?? '—'}</span><span>127.0.0.1 · 仅本机</span><span>SQLite WAL · 单写者</span>
        {last && <span>延迟 {Math.max(1, Math.round(last.ms))} ms</span>}
      </p>
      <p className="st-engine-strip" aria-label={`最近 ${probes.length} 次健康探测，${up} 次在线`}>
        <span aria-hidden="true">
          {Array.from({ length: SLOTS - probes.length }, (_, i) => <span key={`e${i}`} className="is-empty">▁</span>)}
          {probes.map((p, i) => <span key={i} className={p.ok ? 'is-ok' : 'is-bad'}>{p.ok ? '▌' : '▖'}</span>)}
        </span>
        <small>/health 每 5 秒探测 · 右侧为最新</small>
      </p>
    </div>
  );
}
