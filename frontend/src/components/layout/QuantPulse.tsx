import { useEffect, useMemo, useState } from 'react';
import { api } from '../../contracts/api';
import type { Last100RBar } from '../../contracts/types';
import { meter, rColumns } from '../ascii/glyphs';
import { useAppShell } from './AppShellContext';

const WINDOW = 20;
const RTH_OPEN = 9 * 60 + 30, RTH_CLOSE = 16 * 60, PRE_OPEN = 4 * 60, POST_CLOSE = 20 * 60;

type Session = { code: 'RTH' | 'PRE' | 'POST' | 'CLOSED'; label: string; detail: string; ratio: number };

function etParts(now: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return { weekday: get('weekday'), date: `${get('month')}/${get('day')}`, h: Number(get('hour')), m: Number(get('minute')), s: Number(get('second')),
    clock: `${get('hour')}:${get('minute')}:${get('second')}` };
}

function hm(minutes: number) {
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}

/** US equity-index cash session by New York wall clock. Exchange holidays are not modelled. */
function session(weekday: string, minutes: number): Session {
  if (weekday === 'Sat' || weekday === 'Sun') return { code: 'CLOSED', label: 'WEEKEND', detail: '周末休市', ratio: 0 };
  if (minutes >= RTH_OPEN && minutes < RTH_CLOSE) {
    return { code: 'RTH', label: 'RTH LIVE', detail: `距收盘 ${hm(RTH_CLOSE - minutes)}`, ratio: (minutes - RTH_OPEN) / (RTH_CLOSE - RTH_OPEN) };
  }
  if (minutes >= PRE_OPEN && minutes < RTH_OPEN) {
    return { code: 'PRE', label: 'PRE-MKT', detail: `距开盘 ${hm(RTH_OPEN - minutes)}`, ratio: (minutes - PRE_OPEN) / (RTH_OPEN - PRE_OPEN) };
  }
  if (minutes >= RTH_CLOSE && minutes < POST_CLOSE) return { code: 'POST', label: 'AFTER-HRS', detail: '盘后时段', ratio: 1 };
  return { code: 'CLOSED', label: 'CLOSED', detail: '常规时段已收', ratio: minutes < PRE_OPEN ? 0 : 1 };
}

function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/**
 * Sidebar telemetry: the New York session clock and the last trades' realized R
 * as block micro-bars. Privacy mode keeps the bar shapes but prints no figures.
 */
export function QuantPulse() {
  const { page, workbookId, prefs } = useAppShell();
  const now = useNow();
  const et = etParts(now);
  const s = session(et.weekday, et.h * 60 + et.m);
  const [bars, setBars] = useState<Last100RBar[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api.getLastR({ limit: WINDOW, ...(workbookId ? { workbook_id: workbookId } : {}) }, controller.signal)
      .then((data) => { setBars(data); setFailed(false); }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [page, workbookId]);

  const stats = useMemo(() => {
    const values = (bars ?? []).map((b) => Number(b.realized_r)).filter(Number.isFinite);
    const wins = values.filter((v) => v > 0).length;
    const losses = values.filter((v) => v < 0).length;
    const sum = values.reduce((a, v) => a + v, 0);
    return { values, wins, losses, sum, cells: rColumns(values, 4, 1.5) };
  }, [bars]);

  const zen = prefs.zen_mode;
  const pad = Math.max(0, WINDOW - stats.cells.length);
  const row = (key: 'top' | 'base' | 'under') => <>
    {pad > 0 && <span className="qp-pad">{' '.repeat(pad)}</span>}
    {stats.cells.map((c, i) => <span key={i} className={`qp-${c.tone}`}>{c[key]}</span>)}
  </>;

  return (
    <section className="quant-pulse" aria-labelledby="quant-pulse-title">
      <header className="qp-head">
        <h2 id="quant-pulse-title">盘面脉搏</h2>
        <span className={`qp-session qp-session-${s.code.toLowerCase()}`}><i aria-hidden="true" />{s.label}</span>
      </header>
      <p className="qp-clock"><time dateTime={now.toISOString()}>{et.clock}</time><span>ET · {et.weekday} {et.date}</span></p>
      <p className="qp-meter" aria-label={`纽约常规交易时段进度 ${Math.round(s.ratio * 100)}%，${s.detail}`}>
        <span aria-hidden="true"><b>{meter(s.ratio, 16)}</b></span>
        <small>{s.detail}</small>
      </p>
      <div className="qp-bars">
        {stats.cells.length > 0
          ? <pre role="img" aria-label={`最近 ${stats.values.length} 笔有效 R 单微柱：${stats.wins} 胜 ${stats.losses} 负`}>
            {row('top')}{'\n'}{row('base')}{'\n'}<span className="qp-axis">{'┄'.repeat(WINDOW)}</span>{'\n'}{row('under')}
          </pre>
          : <p className="qp-empty">{failed ? 'R 序列读取失败' : bars ? '暂无有效 R 单' : '读取中…'}</p>}
      </div>
      <p className="qp-foot">
        <span>近 {stats.values.length} 笔 R</span>
        <span><b className="qp-pos">{stats.wins}W</b> <b className="qp-neg">{stats.losses}L</b></span>
        <span>Σ <b className={zen ? undefined : stats.sum >= 0 ? 'qp-pos' : 'qp-neg'}>{zen ? '••' : `${stats.sum >= 0 ? '+' : '−'}${Math.abs(stats.sum).toFixed(1)}R`}</b></span>
      </p>
    </section>
  );
}
