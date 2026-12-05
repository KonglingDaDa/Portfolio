import { FileUp, Hourglass, Loader2, Send, Square, Zap } from 'lucide-react';
import type { AgentDataSource, AgentStance, KlineInterval } from '../../contracts/types';
import { KLINE_INTERVALS } from '../../components/charts/klineReplayModel';
import { BAR_COUNTS, SOURCE_LABEL, STANCES, STANCE_LABEL } from './agentLabels';
import type { SubmitModel } from './agentModel';
import { formatCountdown } from './barCloseWait';

export interface ToolbarValue {
  source: AgentDataSource; symbol: string; interval: KlineInterval; barCount: number; stance: AgentStance; waitClose: boolean; follow: boolean;
}

interface Props {
  value: ToolbarValue; onChange: (patch: Partial<ToolbarValue>) => void;
  symbols: readonly { symbol: string; primary: boolean; name: string }[];
  countdown: number | null; waiting: 'countdown' | 'polling' | null;
  submit: SubmitModel; running: boolean; busy: boolean; zen: boolean;
  onSubmit: (forceFull: boolean) => void; onCancel: () => void; onImport: () => void;
}

/** Top control bar of #agent. Every control drives the next run; nothing here is decorative. */
export function AgentToolbar({ value, onChange, symbols, countdown, waiting, submit, running, busy, zen, onSubmit, onCancel, onImport }: Props) {
  const locked = running || waiting !== null;
  return (
    <fieldset className="ag-toolbar" aria-label="盘面 Agent 控制">
      <div className="ag-tb-group">
        <input className="ag-pill ag-symbol" list="ag-symbols" value={value.symbol} spellCheck={false} autoComplete="off" disabled={locked}
          aria-label="品种" placeholder="品种" onChange={(e) => onChange({ symbol: e.target.value.toUpperCase().trim() })} data-testid="agent-symbol-input" />
        <datalist id="ag-symbols">{symbols.map((s) => <option key={s.symbol} value={s.symbol}>{s.primary ? `★ ${s.name}` : s.name}</option>)}</datalist>
        <select className="ag-pill" value={value.interval} disabled={locked} aria-label="周期" onChange={(e) => onChange({ interval: e.target.value as KlineInterval })}
          data-testid="agent-interval-select">{KLINE_INTERVALS.map((i) => <option key={i} value={i}>{i}</option>)}</select>
      </div>
      <i className="ag-tb-sep" aria-hidden="true" />
      <div className="ag-tb-group">
        <fieldset className="ix-seg ix-seg-sm" aria-label="数据源" data-testid="agent-source">
          {(['PUBLIC', 'LOCAL'] as const).map((s) => <button key={s} type="button" aria-pressed={value.source === s} disabled={locked}
            onClick={() => onChange({ source: s })}>{SOURCE_LABEL[s]}</button>)}
        </fieldset>
        <button type="button" className="ag-btn is-quiet" onClick={onImport} disabled={locked || zen} data-testid="agent-import-csv-btn"
          title={zen ? '隐私模式下锁定 CSV 导入' : '导入 OHLCV CSV 到本地缓存；导入后自动切到「本地缓存」'}><FileUp size={14} aria-hidden="true" />导入 CSV</button>
      </div>
      <i className="ag-tb-sep" aria-hidden="true" />
      <div className="ag-tb-group">
        <select className="ag-pill" value={value.barCount} disabled={locked} aria-label="根数" title="送入分析的已收盘 K 线根数"
          onChange={(e) => onChange({ barCount: Number(e.target.value) })} data-testid="agent-barcount-select">
          {BAR_COUNTS.map((n) => <option key={n} value={n}>{n} 根</option>)}</select>
        <label className="ag-pill is-labeled" title="分析倾向：越激进越容易给出挂单">倾向
          <select value={value.stance} disabled={locked} onChange={(e) => onChange({ stance: e.target.value as AgentStance })}
            data-testid="agent-stance-select">{STANCES.map((s) => <option key={s} value={s}>{STANCE_LABEL[s]}</option>)}</select>
        </label>
      </div>
      <i className="ag-tb-sep" aria-hidden="true" />
      <div className="ag-tb-group">
        <label className="ag-check" title="勾选后提交：等当前 K 线收盘、拉到新收盘棒后自动开始分析">
          <input type="checkbox" checked={value.waitClose} disabled={running} onChange={(e) => onChange({ waitClose: e.target.checked })}
            data-testid="agent-wait-close" />等收盘
        </label>
        <span className={`ag-countdown${waiting ? ' is-waiting' : ''}`} data-testid="agent-countdown" aria-live="off"
          title="距当前 K 线收盘（按正在形成的那根 K 线开盘时间取模，与本机时区无关）">
          <Hourglass size={13} aria-hidden="true" />
          {waiting === 'countdown' && `等待 ${formatCountdown(countdown)}`}
          {waiting === 'polling' && '拉取新棒…'}
          {waiting === null && formatCountdown(countdown)}
        </span>
        <label className="ag-check" title="持续跟踪：每根新 K 线收盘后自动再分析一次；每次打开页面默认关闭">
          <input type="checkbox" checked={value.follow} onChange={(e) => onChange({ follow: e.target.checked, ...(e.target.checked ? { waitClose: true } : {}) })}
            data-testid="agent-follow" />跟踪
        </label>
      </div>
      <span className="ag-spacer" />
      <div className="ag-tb-group">
        {running || waiting !== null
          ? <button type="button" className="ag-btn is-danger" onClick={onCancel} disabled={busy} data-testid="agent-submit-btn">
            {busy ? <Loader2 size={14} className="ag-spin" aria-hidden="true" /> : <Square size={13} aria-hidden="true" />}{waiting !== null && !running ? '取消等待' : '取消分析'}
          </button>
          : <>
            {submit.incremental && <button type="button" className="ag-btn" onClick={() => onSubmit(true)} disabled={busy} data-testid="agent-full-btn">全量重算</button>}
            <button type="button" className={`ag-btn is-primary${submit.incremental ? ' is-incremental' : ''}`} onClick={() => onSubmit(false)}
              disabled={busy || !value.symbol} data-testid="agent-submit-btn">
              {busy ? <Loader2 size={14} className="ag-spin" aria-hidden="true" /> : submit.incremental ? <Zap size={14} aria-hidden="true" /> : <Send size={14} aria-hidden="true" />}
              {submit.label}
            </button>
          </>}
      </div>
    </fieldset>
  );
}
