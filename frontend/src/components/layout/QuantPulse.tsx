import { useEffect, useMemo, useState } from 'react';
import { api } from '../../contracts/api';
import type { Last100RBar } from '../../contracts/types';
import { meter, rColumns } from '../ascii/glyphs';
import { nyseHolidayLabel } from '../ui/nyseHoliday';
import { useAppShell } from './AppShellContext';
import { tallyCloseOutcomes } from '../trade/closeOutcome';

const WINDOW = 20;
const RTH_OPEN = 9 * 60 + 30, RTH_CLOSE = 16 * 60, PRE_OPEN = 4 * 60, POST_CLOSE = 20 * 60;

type Session = { code: 'RTH' | 'PRE' | 'POST' | 'CLOSED' | 'HOLIDAY'; label: string; detail: string; ratio: number };

function etParts(now: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return { isoDate: `${get('year')}-${get('month')}-${get('day')}`, weekday: get('weekday'), date: `${get('month')}/${get('day')}`, h: Number(get('hour')), m: Number(get('minute')), s: Number(get('second')),
    clock: `${get('hour')}:${get('minute')}:${get('second')}` };
}

function hm(minutes: number) {
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}

/** R multiple for the readout and accessible names (a risk unit, not a money amount). */
function rText(value: number) {
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}R`;
}

function emptyText(failed: boolean, loaded: boolean) {
  if (failed) return 'R 序列读取失败';
  return loaded ? '暂无有效 R 单' : '读取中…';
}

/** US equity-index cash session by New York wall clock, including full-day NYSE closures. */
function session(isoDate: string, weekday: string, minutes: number): Session {
  if (weekday === 'Sat' || weekday === 'Sun') return { code: 'CLOSED', label: 'WEEKEND', detail: '周末休市', ratio: 0 };
  const holiday = nyseHolidayLabel(isoDate);
  if (holiday) return { code: 'HOLIDAY', label: 'HOLIDAY', detail: holiday, ratio: 0 };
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
 * Sidebar telemetry: the New York session clock and the last trades' realized R as block micro-bars.
 * Each bar is a button: hover / focus reads it out, click expands that trade in History.
 * R is a dimensionless risk unit and remains visible in privacy mode.
 */
export function QuantPulse() {
  const { page, workbookId, navigate } = useAppShell();
  const now = useNow();
  const et = etParts(now);
  const s = session(et.isoDate, et.weekday, et.h * 60 + et.m);
  const [bars, setBars] = useState<Last100RBar[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.getLastR({ limit: WINDOW, ...(workbookId ? { workbook_id: workbookId } : {}) }, controller.signal)
      .then((data) => { setBars(data); setFailed(false); setActive(null); }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [page, workbookId]);

  const stats = useMemo(() => {
    const samples = (bars ?? []).map((bar) => ({ bar, value: Number(bar.realized_r) })).filter((sample) => Number.isFinite(sample.value));
    const values = samples.map((sample) => sample.value);
    const { wins, losses } = tallyCloseOutcomes(samples.map((sample) => ({ outcome: sample.bar.close_outcome, sign: Math.sign(sample.value) })));
    const sum = values.reduce((a, v) => a + v, 0);
    return { samples, values, wins, losses, sum, cells: rColumns(values, 4, 1.5) };
  }, [bars]);

  const pad = Math.max(0, WINDOW - stats.cells.length);
  const describe = (index: number) => {
    const sample = stats.samples[index];
    if (!sample) return '';
    return [`第 ${index + 1} 笔`, sample.bar.symbol, sample.bar.trading_day, rText(sample.value)].join(' · ');
  };
  const picked = active === null ? null : stats.samples[active] ?? null;
  const sumTone = stats.sum >= 0 ? 'qp-pos' : 'qp-neg';
  const sumText = `${stats.sum >= 0 ? '+' : '−'}${Math.abs(stats.sum).toFixed(1)}R`;

  return (
    <section className="quant-pulse" aria-labelledby="quant-pulse-title">
      <header className="qp-head">
        <h2 id="quant-pulse-title">盘面脉搏</h2>
        <span className={`qp-session qp-session-${s.code.toLowerCase()}`}><i aria-hidden="true" />{s.label}</span>
      </header>
      <p className="qp-clock"><time dateTime={now.toISOString()}>{et.clock}</time><span>ET · {et.weekday} {et.date}</span></p>
      <p className="qp-meter">
        <span className="shell-sr-only">纽约常规交易时段进度 {Math.round(s.ratio * 100)}%</span>
        <span aria-hidden="true"><b>{meter(s.ratio, 16)}</b></span>
        <small>{s.detail}</small>
      </p>
      <div className="qp-bars">
        {stats.cells.length > 0
          ? <ol className="qp-cols" aria-label={`最近 ${stats.values.length} 笔有效 R 单微柱：${stats.wins} 胜 ${stats.losses} 负，点击在交易历史展开`}>
            {Array.from({ length: pad }, (_, i) => <li key={`pad-${i}`} className="qp-col-pad" aria-hidden="true" />)}
            {stats.cells.map((cell, i) => {
              const sample = stats.samples[i];
              return <li key={sample?.bar.trade_id ?? i}>
                <button type="button" className={`qp-col qp-${cell.tone}`} aria-label={`${describe(i)}，在交易历史展开`}
                  aria-current={active === i ? 'true' : undefined}
                  onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}
                  onClick={() => { if (sample) navigate('history', { params: { expand: sample.bar.trade_id } }); }}>
                  <span aria-hidden="true">{cell.top}</span>
                  <span aria-hidden="true">{cell.base}</span>
                  <span aria-hidden="true" className="qp-axis">┄</span>
                  <span aria-hidden="true">{cell.under}</span>
                </button>
              </li>;
            })}
          </ol>
          : <p className="qp-empty">{emptyText(failed, bars !== null)}</p>}
      </div>
      {picked && active !== null
        ? <p className="qp-foot qp-readout" aria-hidden="true">
          <span>#{active + 1} {picked.bar.symbol}</span>
          <span>{picked.bar.trading_day.slice(5)}</span>
          <b className={`qp-${stats.cells[active]?.tone ?? 'flat'}`}>{rText(picked.value)}</b>
        </p>
        : <p className="qp-foot">
          <span>近 {stats.values.length} 笔 R</span>
          <span><b className="qp-pos">{stats.wins}W</b> <b className="qp-neg">{stats.losses}L</b></span>
          <span>Σ <b className={sumTone}>{sumText}</b></span>
        </p>}
    </section>
  );
}
