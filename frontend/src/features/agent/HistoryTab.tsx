import { useEffect, useState } from 'react';
import { Clapperboard, Eye, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../../contracts/api';
import type { AgentRunSummary, KlineInterval } from '../../contracts/types';
import { KLINE_INTERVALS } from '../../components/charts/klineReplayModel';
import { errorText } from '../statistics/shared/hooks';
import { DIRECTION_LABEL, MARKET_STATE_LABEL, ORDER_TYPE_LABEL, RUN_STATE_LABEL } from './agentLabels';
import { maskPrices } from './privacy';

interface Props {
  currentId: string | null; reload: number; defaultSymbol: string; zen: boolean;
  onLoad: (id: string) => void; onDemo: (id: string) => void; onDeleted: (id: string) => void;
}

const when = new Intl.DateTimeFormat('zh-CN', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** 历史回放: stored runs (filter by symbol / interval), load, frame-by-frame demo replay and delete. */
export function HistoryTab({ currentId, reload, defaultSymbol, zen, onLoad, onDemo, onDeleted }: Props) {
  const [symbol, setSymbol] = useState('');
  const [interval, setIntervalValue] = useState<KlineInterval | ''>('');
  const [runs, setRuns] = useState<AgentRunSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const [deleting, setDeleting] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    api.listAgentRuns({ limit: 50, ...(symbol ? { symbol } : {}), ...(interval ? { interval } : {}) }, controller.signal)
      .then((list) => { if (!controller.signal.aborted) setRuns(list); },
        (e: unknown) => { if (!controller.signal.aborted) setError(errorText(e)); });
    return () => controller.abort();
  }, [symbol, interval, rev, reload]);

  async function remove(run: AgentRunSummary) {
    if (!window.confirm(`删除 ${run.symbol} ${run.interval} 的这条分析记录？此操作不可恢复。`)) return;
    setDeleting(run.id);
    try { await api.deleteAgentRun(run.id); onDeleted(run.id); setRev((v) => v + 1); } catch (e) { setError(errorText(e)); } finally { setDeleting(null); }
  }

  return (
    <div className="ag-history">
      <div className="ag-history-filters">
        <label className="ag-field">品种<input className="ag-input ag-symbol" value={symbol} placeholder={defaultSymbol || '全部'}
          onChange={(e) => setSymbol(e.target.value.toUpperCase().trim())} /></label>
        <label className="ag-field">周期<select className="ag-input" value={interval} onChange={(e) => setIntervalValue(e.target.value as KlineInterval | '')}>
          <option value="">全部</option>{KLINE_INTERVALS.map((i) => <option key={i} value={i}>{i}</option>)}</select></label>
        <button type="button" className="ag-btn" onClick={() => setRev((v) => v + 1)}><RefreshCw size={14} aria-hidden="true" />刷新</button>
      </div>
      {error && <p className="ag-error" role="alert">读取历史失败：{maskPrices(error, zen)}</p>}
      {!runs && !error && <p className="ag-empty"><Loader2 size={14} className="ag-spin" aria-hidden="true" />正在读取历史…</p>}
      {runs && runs.length === 0 && <p className="ag-empty">还没有分析记录。</p>}
      {runs && runs.length > 0 && <ol className="ag-runs">{runs.map((run) => (
        <li key={run.id} className={run.id === currentId ? 'is-current' : undefined}>
          <div className="ag-run-main">
            <b>{run.symbol} · {run.interval}</b>
            <span>{when.format(new Date(run.created_at))} ET</span>
            <span className={`ag-state is-${run.state.toLowerCase()}`}>{RUN_STATE_LABEL[run.state]}</span>
            {run.is_incremental && <span className="ag-tag">增量 +{run.new_bars_count}</span>}
            {run.gate_short_circuited && <span className="ag-tag">短路</span>}
          </div>
          <div className="ag-run-sub">
            {run.market_state && MARKET_STATE_LABEL[run.market_state]}{run.direction && ` · ${DIRECTION_LABEL[run.direction]}`}
            {run.order_type && ` · ${ORDER_TYPE_LABEL[run.order_type]}`}{run.trade_confidence != null && ` · 置信 ${run.trade_confidence}`}
            {run.error_message && <span className="ag-error"> · {maskPrices(run.error_message, zen)}</span>}
          </div>
          <div className="ag-run-actions">
            <button type="button" className="ag-btn" onClick={() => onLoad(run.id)}><Eye size={14} aria-hidden="true" />载入查看</button>
            <button type="button" className="ag-btn" onClick={() => onDemo(run.id)} disabled={run.state !== 'DONE'} data-testid="agent-demo-replay-btn">
              <Clapperboard size={14} aria-hidden="true" />🎬 逐帧回放
            </button>
            <button type="button" className="ag-btn is-ghost" onClick={() => void remove(run)} disabled={deleting === run.id} aria-label={`删除 ${run.symbol} ${run.interval} 记录`}>
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </div>
        </li>))}</ol>}
    </div>
  );
}
