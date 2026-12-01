import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, BookMarked, Check, ChevronsRight, Gauge, Lightbulb, Pencil, Plus, Quote, Search, ShieldCheck, Trash2, TrendingUp, X } from 'lucide-react';
import { api } from '../../contracts/api';
import { AINumberText } from '../../components/trade/AINumberText';
import { hasMoneyText } from '../../components/trade/aiNumbers';
import { InfoTip } from '../../components/ui/InfoTip';
import type {
  DailyConclusion, DailyExecution, DailyOverview, DailyReview, ExecutionNote, Lesson, MarketPhase, PatternCard, ReflectionPrompt, ReviewItem, TradeDetail, Unit,
} from '../../contracts/types';
import { AIField, ReadEditText } from './aiDraft';
import type { AIBinding } from './aiDraft';
import { didntItems, noteKeyAt, withItems, workedItems } from './aiMerge';
import { decimalSign, magnitude, money, numText, pctText, rText, toneClass } from './format';
import { describeError, isAbort, RED_LINE_META } from './labels';
import { meter } from '../../components/ascii/glyphs';
import { NoteEditor } from './NoteEditor';
import { GradeSeal, Notice } from './ui';

/* ---------------- shared bits ---------------- */

const BIAS_LABEL: Record<string, string> = { BULL: '偏多', BEAR: '偏空', NEUTRAL: '中性' };
const GAUGE_STATUS: Partial<Record<string, string>> = { BREACHED: '已越线 · 违规', WARNING: '接近红线' };
/** Recurrence cell: no trading day (void), traded with the mistake (hit), traded clean. */
function recurTone(tradeCount: number | undefined) {
  if (tradeCount === undefined) return ' is-void';
  return tradeCount > 0 ? ' is-hit' : '';
}

function tradeLabel(trades: TradeDetail[], id: string | undefined) {
  if (!id) return null;
  const index = [...trades].sort((a, b) => a.opened_at.localeCompare(b.opened_at)).findIndex((trade) => trade.id === id);
  return index >= 0 ? `第 ${index + 1} 笔` : null;
}

function TradeSelect({ trades, value, onChange, label }: { trades: TradeDetail[]; value: string | undefined; onChange: (id: string | undefined) => void; label: string }) {
  const ordered = [...trades].sort((a, b) => a.opened_at.localeCompare(b.opened_at));
  return <select aria-label={label} value={value ?? ''} onChange={(event) => onChange(event.target.value || undefined)}>
    <option value="">不关联交易</option>
    {ordered.map((trade, index) => <option key={trade.id} value={trade.id}>第 {index + 1} 笔 · {trade.symbol} {trade.direction === 'LONG' ? '多' : '空'}</option>)}
  </select>;
}

function withTrade<T extends { trade_id?: string }>(item: T, id: string | undefined): T {
  const { trade_id: _drop, ...rest } = item;
  return (id ? { ...rest, trade_id: id } : rest) as T;
}

/** Mini P&L sequence by entry order. Labels stay horizontal at any width (fixes ref. 03/06). */
export function PnLSequence({ values, zen }: { values: string[]; zen: boolean }) {
  const max = Math.max(...values.map(magnitude), 0);
  return <figure className="jr-seq" aria-label="按入场顺序的逐笔盈亏">
    <figcaption>逐笔净收益（按入场顺序）</figcaption>
    <div className="jr-seq-bars">
      {values.length === 0 && <span className="jr-muted">—</span>}
      {values.map((value, index) => {
        // In Zen mode bar heights are uniform so proportions cannot reveal amounts.
        const sign = decimalSign(value);
        const height = zen ? 30 : max === 0 ? 0 : (magnitude(value) / max) * 50;
        return <span key={index} className="jr-seq-slot" role="img" aria-label={`第 ${index + 1} 笔 ${money(value, zen, true)}`}
          title={`第 ${index + 1} 笔 ${money(value, zen, true)}`}>
          <span className={`jr-seq-bar ${sign === 0 ? 'is-flat' : sign > 0 ? 'is-pos' : 'is-neg'}`} style={{ blockSize: sign === 0 ? '2px' : `${height}%` }} />
        </span>;
      })}
    </div>
  </figure>;
}

/* ---------------- 01 OVERVIEW ---------------- */

function PhaseCard({ phase, index, zen, onChange, onRemove }: { phase: MarketPhase; index: number; zen: boolean; onChange: (next: MarketPhase) => void; onRemove: () => void }) {
  const [editing, setEditing] = useState(!phase.title && !phase.narrative);
  // Zen mode never puts amounts or the MM price level into raw input values: the card stays in masked read mode.
  const locked = zen && (hasMoneyText(phase.title) || hasMoneyText(phase.narrative) || Boolean(phase.measured_move_target));
  const set = (key: keyof MarketPhase, value: string) => {
    const next: MarketPhase = { ...phase };
    if (key === 'first_bar' || key === 'last_bar') {
      const n = Number.parseInt(value, 10);
      if (Number.isFinite(n) && n > 0) next[key] = n; else delete next[key];
    } else if (key === 'title' || key === 'narrative') next[key] = value;
    else if (value.trim()) next[key] = value.trim();
    else delete next[key];
    onChange(next);
  };
  const bars = phase.first_bar ? `Bar ${phase.first_bar}${phase.last_bar ? `–${phase.last_bar}` : ''}` : null;
  const time = phase.start_time ? `${phase.start_time}${phase.end_time ? `–${phase.end_time}` : ''}` : null;
  if (editing && !locked) {
    return <li className="jr-phase is-editing">
      <div className="jr-form-grid jr-form-grid-tight">
        <label className="jr-field jr-span-2"><span className="jr-field-label">阶段标题</span><input value={phase.title} onChange={(e) => set('title', e.target.value)} placeholder="大幅低开假突破" /></label>
        <label className="jr-field"><span className="jr-field-label">开始</span><input type="time" value={phase.start_time ?? ''} onChange={(e) => set('start_time', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">结束</span><input type="time" value={phase.end_time ?? ''} onChange={(e) => set('end_time', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">起始 Bar</span><input type="number" min={1} value={phase.first_bar ?? ''} onChange={(e) => set('first_bar', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">结束 Bar</span><input type="number" min={1} value={phase.last_bar ?? ''} onChange={(e) => set('last_bar', e.target.value)} /></label>
        <label className="jr-field"><span className="jr-field-label">多空偏向</span>
          <select value={phase.bias ?? ''} onChange={(e) => set('bias', e.target.value)}>
            <option value="">未标注</option><option value="BULL">偏多</option><option value="BEAR">偏空</option><option value="NEUTRAL">中性 / 震荡</option>
          </select>
        </label>
        <label className="jr-field"><span className="jr-field-label">等距目标 MM</span><input inputMode="decimal" value={phase.measured_move_target ?? ''} onChange={(e) => set('measured_move_target', e.target.value)} placeholder="7015.25" /></label>
        <label className="jr-field jr-span-4"><span className="jr-field-label">过程描述</span><textarea className="jr-textarea" rows={3} value={phase.narrative} onChange={(e) => set('narrative', e.target.value)} /></label>
      </div>
      <div className="jr-foot-actions">
        <button type="button" className="jr-chip-btn" onClick={onRemove}><Trash2 size={14} aria-hidden="true" />删除阶段</button>
        <span className="jr-spacer" />
        <button type="button" className="jr-chip-btn" onClick={() => setEditing(false)}><Check size={14} aria-hidden="true" />完成</button>
      </div>
    </li>;
  }
  const biasLabel = phase.bias ? BIAS_LABEL[phase.bias] ?? null : null;
  return <li className={`jr-phase bias-${(phase.bias ?? 'none').toLowerCase()}`}>
    <div className="jr-phase-head">
      <span className="jr-phase-no">{String(index + 1).padStart(2, '0')}</span>
      <h4>{phase.title ? <AINumberText text={phase.title} zen={zen} /> : '未命名阶段'}</h4>
      <button type="button" className="jr-icon-btn" aria-label={`编辑阶段 ${index + 1}`} disabled={locked}
        title={locked ? '隐私模式：含金额或点位，关闭后可编辑' : '编辑'} onClick={() => setEditing(true)}><Pencil size={14} aria-hidden="true" /></button>
    </div>
    <p className="jr-phase-meta">
      {time && <span>{time}</span>}{bars && <span>{bars}</span>}{biasLabel && <span className="jr-phase-bias">{biasLabel}</span>}
      {phase.measured_move_target && (zen
        ? <span className="is-masked" aria-label="等距目标已隐藏" title="隐私模式：点位已隐藏">MM ••••</span>
        : <span>MM {numText(phase.measured_move_target, 2)}</span>)}
    </p>
    <p className="jr-phase-text">{phase.narrative ? <AINumberText text={phase.narrative} zen={zen} /> : <span className="jr-muted">（暂无描述）</span>}</p>
  </li>;
}

/** Qualitative glance that never repeats the header numbers: symbols, sides, styles, missing R. */
function QuickLook({ trades }: { trades: TradeDetail[] }) {
  if (trades.length === 0) return null;
  const symbols = Array.from(new Set(trades.map((trade) => trade.symbol)));
  const long = trades.filter((trade) => trade.direction === 'LONG').length;
  const swing = trades.filter((trade) => trade.trade_style === 'SWING').length;
  const missingR = trades.filter((trade) => trade.closed_at !== null && trade.realized_r === null).length;
  const keys = trades.filter((trade) => trade.is_key_trade).length;
  return <ul className="jr-quicklook" aria-label="当日定性速览">
    <li><span>品种</span><b>{symbols.join(' / ')}</b></li>
    <li><span>多空</span><b>多 {long} · 空 {trades.length - long}</b></li>
    <li><span>构成</span><b>Swing {swing} · Scalp {trades.length - swing}</b></li>
    {keys > 0 && <li className="is-key"><span>关键单</span><b>{keys} 笔</b></li>}
    {missingR > 0 && <li className="is-warn"><span>缺 R</span><b>{missingR} 笔未填止损</b></li>}
  </ul>;
}

export function OverviewSection({ overview, onChange, review, zen, ai }: {
  overview: DailyOverview; onChange: (next: DailyOverview) => void; review: DailyReview; zen: boolean; ai: AIBinding;
}) {
  const best = review.trades.find((trade) => trade.id === review.performance.best_trade_id);
  const dist = review.execution_grades;
  const risky = review.discipline.red_lines.some((line) => line.status === 'BREACHED' || line.status === 'WARNING');
  return <>
    <div className="jr-overview">
      <div className="jr-summary-card">
        <AIField ai={ai} k="overview.executive_summary">
          <ReadEditText label="Executive Summary" zen={zen} rows={5} className="is-summary" value={overview.executive_summary}
            header={<span className="jr-field-label jr-summary-label"><Quote size={15} aria-hidden="true" />Executive Summary · 一句话总结</span>}
            placeholder="今天做对了什么、错在哪里、下个交易日第一条执行规则是什么。"
            onChange={(executive_summary) => onChange({ ...overview, executive_summary })} />
        </AIField>
        <QuickLook trades={review.trades} />
      </div>
      <div className="jr-diag-cards">
        <article className="jr-diag jr-diag-edge">
          <AIField ai={ai} k="overview.edge_note">
            <ReadEditText label="EDGE 今天的优势" zen={zen} rows={3} value={overview.edge_note}
              header={<header><TrendingUp size={15} aria-hidden="true" /><span className="jr-diag-tag">EDGE</span><span>今天的优势</span></header>}
              placeholder={best ? `${best.setup_tags[0] ?? best.symbol} · ${money(best.net_pnl, zen, true)}` : '最有效的 Setup / 行为'}
              onChange={(edge_note) => onChange({ ...overview, edge_note })} />
          </AIField>
        </article>
        <article className={`jr-diag jr-diag-danger${!overview.danger_note.trim() && !risky && review.trades.length > 0 ? ' is-safe' : ''}`}>
          <AIField ai={ai} k="overview.danger_note">
            <ReadEditText label="DANGER 今天的风险" zen={zen} rows={3} value={overview.danger_note}
              header={<header><AlertTriangle size={15} aria-hidden="true" /><span className="jr-diag-tag">DANGER</span><span>今天的风险</span></header>}
              empty={!risky && review.trades.length > 0
                ? <p className="jr-diag-safe"><ShieldCheck size={15} aria-hidden="true" />零触线 · 红线全部安全</p>
                : <span className="jr-diag-empty">{risky ? '有红线接近或越线，记一句风险来源。' : '暂无明确发现'}</span>}
              onChange={(danger_note) => onChange({ ...overview, danger_note })} />
          </AIField>
        </article>
        <article className="jr-diag jr-diag-exec">
          <header><Gauge size={15} aria-hidden="true" /><span className="jr-diag-tag">EXECUTION</span><span>执行质量</span></header>
          <p className="jr-diag-line"><GradeSeal grade={overview.daily_grade === 'NONE' ? review.discipline.suggested_grade : overview.daily_grade} />
            <span>A {dist.a} · B {dist.b} · C {dist.c} · F {dist.f}{dist.none ? ` · 未评 ${dist.none}` : ''}</span></p>
          <p className="jr-diag-line"><span>红线合规率 {pctText(review.discipline.compliance_rate, 0)}</span>
            <span className="jr-term-meter" aria-hidden="true">{meter(complianceRatio(review.discipline.compliance_rate), 14)}</span></p>
        </article>
      </div>
    </div>
    <div className="jr-subhead">
      <h3>盘面分阶段叙事 · Market Phases</h3>
      <button type="button" className="jr-chip-btn" onClick={() => onChange({ ...overview, market_phases: [...overview.market_phases, { title: '', narrative: '' }] })}>
        <Plus size={14} aria-hidden="true" />添加阶段
      </button>
    </div>
    <AIField ai={ai} k="overview.market_phases">
      {overview.market_phases.length === 0
        ? <p className="jr-muted jr-empty-line">按时间与 K 线编号记录大盘怎么走、每个阶段在干嘛（如 Bar 1–8 低开假突破 → Bar 30–81 微通道强趋势）。没有图表证据时 AI 只写时段描述。</p>
        : <ol className="jr-phases">{overview.market_phases.map((phase, index) => <PhaseCard key={index} phase={phase} index={index} zen={zen}
          onChange={(next) => onChange({ ...overview, market_phases: overview.market_phases.map((entry, i) => i === index ? next : entry) })}
          onRemove={() => onChange({ ...overview, market_phases: overview.market_phases.filter((_, i) => i !== index) })} />)}</ol>}
    </AIField>
  </>;
}

const complianceRatio = (rate: string | null) => rate == null ? 0 : Math.min(100, Math.max(0, Number.parseFloat(rate))) / 100;

/**
 * One uptime-bar cell per trade in entry order (ascii.rest uptime-bar look): green kept every red line,
 * red touched one. Each cell jumps to that trade in 02 KEY TRADES.
 */
function TradeLineStrip({ trades, violated, onFocusTrade }: { trades: TradeDetail[]; violated: Set<string>; onFocusTrade: (id: string) => void }) {
  const ordered = [...trades].sort((a, b) => a.opened_at.localeCompare(b.opened_at));
  const bad = ordered.filter((trade) => violated.has(trade.id)).length;
  return <fieldset className="jr-uptime" aria-label={`逐笔红线状态：${ordered.length - bad} 笔合规，${bad} 笔触线`}>
    <span className="jr-uptime-cells">{ordered.map((trade, index) => {
      const hit = violated.has(trade.id);
      return <button key={trade.id} type="button" className={hit ? 'is-bad' : 'is-ok'} onClick={() => onFocusTrade(trade.id)}
        aria-label={`第 ${index + 1} 笔 ${trade.symbol} ${hit ? '触碰红线' : '合规'}，定位到关键交易`}
        title={`第 ${index + 1} 笔 · ${trade.symbol} · ${hit ? '触线' : '合规'}`}><span aria-hidden="true">{hit ? '×' : '█'}</span></button>;
    })}</span>
    <small aria-hidden="true">逐笔红线 · 按入场顺序 · 点格定位</small>
  </fieldset>;
}

/* ---------------- 03 EXECUTION ---------------- */

function ExecNoteItem({ note, index, trades, zen, onChange, onRemove, onFocusTrade }: {
  note: ExecutionNote; index: number; trades: TradeDetail[]; zen: boolean; onChange: (next: ExecutionNote) => void; onRemove: () => void; onFocusTrade: (id: string) => void;
}) {
  const [editing, setEditing] = useState(!note.category.trim() && !note.comment.trim());
  const locked = zen && hasMoneyText(note.comment);
  const link = note.trade_id && <button type="button" className="jr-chip-btn" onClick={() => onFocusTrade(note.trade_id ?? '')}>{tradeLabel(trades, note.trade_id) ?? '交易'}<ArrowRight size={13} aria-hidden="true" /></button>;
  if (editing && !locked) {
    return <div className="jr-note-item is-editing">
      <div className="jr-note-top">
        <input aria-label={`评语 ${index + 1} 维度`} className="jr-note-cat" value={note.category} placeholder="维度（如 出场与利润保护）" onChange={(e) => onChange({ ...note, category: e.target.value })} />
        <TradeSelect trades={trades} label={`评语 ${index + 1} 关联交易`} value={note.trade_id} onChange={(id) => onChange(withTrade(note, id))} />
        <button type="button" className="jr-icon-btn" aria-label={`删除评语 ${index + 1}`} onClick={onRemove}><Trash2 size={14} aria-hidden="true" /></button>
        <button type="button" className="jr-chip-btn" onClick={() => setEditing(false)}><Check size={14} aria-hidden="true" />完成</button>
      </div>
      <textarea aria-label={`评语 ${index + 1} 内容`} className="jr-textarea" rows={3} value={note.comment} onChange={(e) => onChange({ ...note, comment: e.target.value })} />
    </div>;
  }
  return <div className="jr-note-item">
    <div className="jr-note-top">
      <b className="jr-note-title">{note.category || '未命名维度'}</b>{link}
      <span className="jr-spacer" />
      <button type="button" className="jr-icon-btn" aria-label={`编辑评语 ${index + 1}`} disabled={locked} title={locked ? '隐私模式：含金额，关闭后可编辑' : '编辑'} onClick={() => setEditing(true)}><Pencil size={14} aria-hidden="true" /></button>
      <button type="button" className="jr-icon-btn" aria-label={`删除评语 ${index + 1}`} onClick={onRemove}><Trash2 size={14} aria-hidden="true" /></button>
    </div>
    {note.comment.trim() ? <AINumberText text={note.comment} zen={zen} multiline className="jr-note-text" /> : <p className="jr-muted">（暂无评语）</p>}
  </div>;
}

export function ExecutionSection({ execution, onChange, review, onFocusTrade, zen, ai }: {
  execution: DailyExecution; onChange: (next: DailyExecution) => void; review: DailyReview; onFocusTrade: (id: string) => void; zen: boolean; ai: AIBinding;
}) {
  const dist = review.execution_grades;
  const total = dist.a + dist.b + dist.c + dist.f + dist.none;
  const parts = [['A', dist.a], ['B', dist.b], ['C', dist.c], ['F', dist.f], ['NONE', dist.none]] as const;
  const rate = review.discipline.compliance_rate;
  const rateNum = rate == null ? 0 : Math.min(100, Math.max(0, Number.parseFloat(rate)));
  const violatedCount = new Set(review.discipline.red_lines.flatMap((line) => line.trade_i_ds)).size;
  const setNote = (index: number, next: ExecutionNote) => onChange({ notes: execution.notes.map((note, i) => i === index ? next : note) });
  return <div className="jr-exec">
    <div className="jr-exec-left">
      <h3 className="jr-h3">执行等级分布</h3>
      {total === 0 ? <p className="jr-muted">当日无交易。</p> : <>
        <div className="jr-stack" role="img" aria-label={parts.map(([grade, count]) => `${grade === 'NONE' ? '未评' : grade} ${count} 笔`).join('，')}>
          {parts.filter(([, count]) => count > 0).map(([grade, count]) => <span key={grade} className={`jr-stack-seg g-${grade.toLowerCase()}`} style={{ flexGrow: count }}>
            {grade === 'NONE' ? '未评' : grade}·{count}
          </span>)}
        </div>
        <ul className="jr-stack-legend">{parts.map(([grade, count]) => <li key={grade}><GradeSeal grade={grade} /> {count} 笔 · {total ? Math.round((count / total) * 100) : 0}%</li>)}</ul>
      </>}
      <h3 className="jr-h3">红线合规率</h3>
      <div className="jr-progress-row">
        <progress className={`jr-progress ${rateNum < 100 && rate != null ? 'is-warn' : ''}`} max={100} value={rateNum} aria-label="红线合规率" />
        <b>{pctText(rate, 0)}</b>
      </div>
      <p className="jr-muted">{review.trades.length - violatedCount} / {review.trades.length} 笔未触碰硬性红线</p>
      {review.trades.length > 0 && <TradeLineStrip trades={review.trades} violated={new Set(review.discipline.red_lines.flatMap((line) => line.trade_i_ds))} onFocusTrade={onFocusTrade} />}
    </div>
    <div className="jr-exec-right">
      <div className="jr-subhead">
        <h3 className="jr-h3">分维度执行评语</h3>
        <button type="button" className="jr-chip-btn" onClick={() => onChange({ notes: [...execution.notes, { category: '', comment: '' }] })}><Plus size={14} aria-hidden="true" />添加评语</button>
      </div>
      {execution.notes.length === 0 && <p className="jr-muted jr-empty-line">如「结构识别与入场时机」「出场与利润保护」「仓位与名义止损匹配」。AI 诊断按维度合并，重复点击不会重复追加。</p>}
      <ul className="jr-notes">
        {execution.notes.map((note, index) => <li key={index}>
          <AIField ai={ai} k={noteKeyAt(index)}>
            <ExecNoteItem note={note} index={index} trades={review.trades} zen={zen} onFocusTrade={onFocusTrade}
              onChange={(next) => setNote(index, next)} onRemove={() => onChange({ notes: execution.notes.filter((_, i) => i !== index) })} />
          </AIField>
        </li>)}
      </ul>
    </div>
  </div>;
}

/* ---------------- 04 BEHAVIOR ---------------- */

export function BehaviorSection({ review, zen }: { review: DailyReview; zen: boolean }) {
  const counts = new Map<string, number>();
  for (const trade of review.trades) for (const tag of trade.mistake_tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const recurrences = [...review.discipline.mistake_recurrences].sort((a, b) => b.days_with_mistake - a.days_with_mistake);
  return <>
    <div className="jr-behavior">
      <article className="jr-panel">
        <h3 className="jr-h3">当日错误标签</h3>
        {counts.size === 0 ? <p className="jr-ok-line"><Check size={15} aria-hidden="true" />今天没有勾选错误标签。</p>
          : <ul className="jr-mistakes">{[...counts].sort((a, b) => b[1] - a[1]).map(([tag, count]) => <li key={tag}>
            <span>{tag}</span><b>{count} 笔</b>
            <span className="jr-mistake-track" aria-hidden="true"><span style={{ inlineSize: `${Math.min(100, count / review.trades.length * 100)}%` }} /></span>
          </li>)}</ul>}
      </article>
      <article className="jr-panel">
        <h3 className="jr-h3">近 10 个交易日复发 · Mistake Recurrences</h3>
        {recurrences.length === 0 ? <p className="jr-muted">近 10 个交易日没有错误标签记录。</p>
          : <ul className="jr-recur">{recurrences.map((item) => <li key={item.tag}>
            <span className="jr-recur-tag">{item.tag}</span>
            <span className="jr-recur-cells" role="img" aria-label={`${item.tag}：近 ${item.days.length} 个交易日中 ${item.days_with_mistake} 天出现`}>
              {Array.from({ length: 10 }, (_, index) => {
                const day = item.days[item.days.length - 10 + index];
                return <span key={index} className={`jr-recur-cell${recurTone(day?.trade_count)}`} title={day ? `${day.trading_day}：${day.trade_count} 笔` : '无交易日'} />;
              })}
            </span>
            <b className={item.days_with_mistake >= 3 ? 'is-neg' : ''}>{item.days_with_mistake}/{Math.min(10, item.days.length)} 天</b>
          </li>)}</ul>}
      </article>
    </div>
    <h3 className="jr-h3 jr-gap">6 项硬性纪律红线距离</h3>
    <ul className="jr-gauges">
      {review.discipline.red_lines.map((line) => {
        const meta = RED_LINE_META[line.key];
        const ratio = line.ratio_pct == null ? 0 : Math.max(0, Number.parseFloat(line.ratio_pct));
        const disabled = line.status === 'DISABLED';
        const format = (value: string) => meta.unit === 'money' ? money(value, zen) : `${numText(value, meta.unit === 'pct' ? 1 : 2)}${meta.suffix}`;
        // Track spans 0–150% so a breach visibly overflows past the 100% tick.
        const fill = Math.min(ratio, 150) / 1.5;
        const statusText = disabled ? '未启用' : GAUGE_STATUS[line.status] ?? '安全';
        return <li key={line.key} className={`jr-gauge is-${line.status.toLowerCase()}`}>
          <div className="jr-gauge-head">
            <b>{meta.title} <InfoTip content={meta.rule} label={`${meta.title}规则说明`} /></b>
            <span className="jr-gauge-status">{statusText}</span>
          </div>
          <p className="jr-gauge-val"><span className="jr-gauge-actual">{format(line.actual)}</span><span className="jr-muted"> / {format(line.threshold)}</span>
            <span className="jr-gauge-pct">{line.ratio_pct == null ? '—' : `${Math.round(ratio)}%`}</span></p>
          <meter className="jr-sr-only" min={0} max={150} low={80} high={100} optimum={0} value={Math.min(ratio, 150)} aria-label={`${meta.title} 占阈值 ${Math.round(ratio)}%`} />
          <div className="jr-gauge-track" aria-hidden="true">
            <span className="jr-gauge-fill" style={{ inlineSize: `${fill}%` }} />
            <span className="jr-gauge-warn" aria-hidden="true" />
            <span className="jr-gauge-limit" aria-hidden="true" />
            {ratio > 150 && <span className="jr-gauge-over" aria-hidden="true"><ChevronsRight size={13} strokeWidth={2.5} /></span>}
          </div>
          {line.trade_i_ds.length > 0 && <p className="jr-gauge-trigger">触发：{line.trade_i_ds.map((id) => tradeLabel(review.trades, id) ?? id).join('、')}</p>}
        </li>;
      })}
    </ul>
  </>;
}

/* ---------------- 05 REVIEW ---------------- */

function ItemCard({ item, index, title, trades, zen, onChange, onRemove, onFocusTrade }: {
  item: ReviewItem; index: number; title: string; trades: TradeDetail[]; zen: boolean;
  onChange: (next: ReviewItem) => void; onRemove: () => void; onFocusTrade: (id: string) => void;
}) {
  const [editing, setEditing] = useState(!item.title.trim() && !item.detail.trim());
  const locked = zen && (hasMoneyText(item.title) || hasMoneyText(item.detail));
  if (editing && !locked) {
    return <li className="jr-item is-editing">
      <input aria-label={`${title} 第 ${index + 1} 条标题`} className="jr-item-title-input" value={item.title} placeholder="一句话结论" onChange={(e) => onChange({ ...item, title: e.target.value })} />
      <textarea aria-label={`${title} 第 ${index + 1} 条说明`} className="jr-textarea" rows={3} value={item.detail} placeholder="依据与细节：哪一笔、哪个动作、为什么" onChange={(e) => onChange({ ...item, detail: e.target.value })} />
      <div className="jr-foot-actions">
        <TradeSelect trades={trades} label={`${title} 第 ${index + 1} 条关联交易`} value={item.trade_id} onChange={(id) => onChange(withTrade(item, id))} />
        <span className="jr-spacer" />
        <button type="button" className="jr-icon-btn" aria-label={`删除 ${title} 第 ${index + 1} 条`} onClick={onRemove}><Trash2 size={14} aria-hidden="true" /></button>
        <button type="button" className="jr-chip-btn" onClick={() => setEditing(false)}><Check size={14} aria-hidden="true" />完成</button>
      </div>
    </li>;
  }
  return <li className="jr-item">
    <div className="jr-item-head">
      <b><AINumberText text={item.title || '（未命名）'} zen={zen} /></b>
      {item.trade_id && <button type="button" className="jr-chip-btn" onClick={() => onFocusTrade(item.trade_id ?? '')}>{tradeLabel(trades, item.trade_id) ?? '交易'}<ArrowRight size={13} aria-hidden="true" /></button>}
      <span className="jr-spacer" />
      <button type="button" className="jr-icon-btn" aria-label={`编辑 ${title} 第 ${index + 1} 条`} disabled={locked} onClick={() => setEditing(true)}><Pencil size={14} aria-hidden="true" /></button>
      <button type="button" className="jr-icon-btn" aria-label={`删除 ${title} 第 ${index + 1} 条`} onClick={onRemove}><X size={14} aria-hidden="true" /></button>
    </div>
    {item.detail.trim() && <AINumberText text={item.detail} zen={zen} multiline className="jr-item-detail" />}
  </li>;
}

/** 05 What Worked / What Didn't as { title, detail, trade_id } cards (legacy string rows load as titles). */
function ItemsCard({ title, tone, items, onChange, trades, zen, onFocusTrade }: {
  title: string; tone: 'good' | 'bad'; items: ReviewItem[]; onChange: (next: ReviewItem[]) => void; trades: TradeDetail[]; zen: boolean; onFocusTrade: (id: string) => void;
}) {
  return <article className={`jr-list-card is-${tone}`}>
    <div className="jr-subhead">
      <h3 className="jr-h3">{title}</h3>
      <button type="button" className="jr-chip-btn" onClick={() => onChange([...items, { title: '', detail: '' }])}><Plus size={14} aria-hidden="true" />添加</button>
    </div>
    {items.length === 0 && <p className="jr-muted jr-empty-line">{tone === 'good' ? '如：拿住了 Second Entry 主波段，没有提前离场。' : '如：趋势转震荡后仍突破追单，形成三连 whipsaw。'}</p>}
    <ul className="jr-items">{items.map((item, index) => <ItemCard key={index} item={item} index={index} title={title} trades={trades} zen={zen} onFocusTrade={onFocusTrade}
      onChange={(next) => onChange(items.map((entry, i) => i === index ? next : entry))} onRemove={() => onChange(items.filter((_, i) => i !== index))} />)}</ul>
  </article>;
}

/** 「今天值得想一想的 N 件事」: each prompt jumps to its trade and leaves a way back. */
function ReflectionPrompts({ prompts, onChange, trades, zen, onJumpTrade }: {
  prompts: ReflectionPrompt[]; onChange: (next: ReflectionPrompt[]) => void; trades: TradeDetail[]; zen: boolean; onJumpTrade: (tradeId: string, anchorId: string) => void;
}) {
  const [draft, setDraft] = useState('');
  return <article className="jr-reflect">
    <h3 className="jr-h3"><Lightbulb size={16} aria-hidden="true" />今天值得想一想的 {prompts.length} 件事</h3>
    {prompts.length === 0 && <p className="jr-muted jr-empty-line">AI 诊断会基于当天证据提出 2～3 个追问；也可以自己写下想不通的问题。</p>}
    <ol className="jr-reflect-list">{prompts.map((prompt, index) => {
      const anchor = `jr-reflect-${index}`;
      const label = tradeLabel(trades, prompt.trade_id);
      return <li key={index} id={anchor} tabIndex={-1}>
        <span className="jr-reflect-no">{index + 1}</span>
        <div className="jr-reflect-body">
          <p className="jr-reflect-q"><AINumberText text={prompt.question} zen={zen} />{prompt.facet && <span className="jr-reflect-facet">{prompt.facet}</span>}</p>
          {prompt.evidence && <p className="jr-reflect-ev"><AINumberText text={prompt.evidence} zen={zen} /></p>}
        </div>
        {prompt.trade_id && label && <button type="button" className="jr-chip-btn jr-reflect-jump" onClick={() => onJumpTrade(prompt.trade_id ?? '', anchor)}>{label}<ArrowRight size={13} aria-hidden="true" /></button>}
        <button type="button" className="jr-icon-btn" aria-label={`删除第 ${index + 1} 个追问`} onClick={() => onChange(prompts.filter((_, i) => i !== index))}><X size={14} aria-hidden="true" /></button>
      </li>;
    })}</ol>
    <form className="jr-inline-form jr-reflect-add" onSubmit={(event) => { event.preventDefault(); if (draft.trim()) { onChange([...prompts, { question: draft.trim(), evidence: '' }]); setDraft(''); } }}>
      <input aria-label="新增一个追问" value={draft} placeholder="写下一个想不通的问题…" onChange={(e) => setDraft(e.target.value)} />
      <button type="submit" className="jr-chip-btn"><Plus size={14} aria-hidden="true" />添加</button>
    </form>
  </article>;
}

function PatternCardView({ card, onRemove }: { card: PatternCard; onRemove?: () => void }) {
  return <li className="jr-pattern">
    <div className="jr-pattern-head">
      <span className={`jr-src ${card.is_book_explicit ? 'is-book' : 'is-mine'}`}>{card.is_book_explicit ? '原书明确观点' : '个人实战推论'}</span>
      <b>{card.title}</b>{card.category && <span className="jr-muted">· {card.category}</span>}
      {onRemove && <button type="button" className="jr-icon-btn" aria-label={`取消关联 ${card.title}`} onClick={onRemove}><X size={14} aria-hidden="true" /></button>}
    </div>
    <p>{card.summary}</p>
    {card.is_book_explicit && <p className="jr-pattern-ref">《{card.book_name || '未填书名'}》{card.chapter_ref && ` · ${card.chapter_ref}`} · 印刷页 {card.print_page || '—'} / PDF 页 {card.pdf_page || '—'}</p>}
  </li>;
}

/** One Trading Lesson. In Zen mode a lesson carrying an amount renders masked and read-only, never as raw input values. */
function LessonRow({ lesson, index, trades, zen, onChange, onRemove, onFocusTrade }: {
  lesson: Lesson; index: number; trades: TradeDetail[]; zen: boolean; onChange: (next: Lesson) => void; onRemove: () => void; onFocusTrade: (id: string) => void;
}) {
  const locked = zen && (hasMoneyText(lesson.title) || hasMoneyText(lesson.action));
  return <li className="jr-lesson">
    <span className="jr-lesson-no">{index + 1}</span>
    {locked
      ? <div className="jr-lesson-body" title="隐私模式：含金额，关闭后可编辑">
        <b className="jr-lesson-title"><AINumberText text={lesson.title || '（未命名规则）'} zen={zen} /></b>
        {lesson.action.trim() && <AINumberText text={lesson.action} zen={zen} multiline className="jr-item-detail" />}
        <small className="jr-muted">隐私模式：含金额，关闭后可编辑</small>
      </div>
      : <div className="jr-lesson-body">
        <input aria-label={`教训 ${index + 1} 标题`} className="jr-lesson-title" value={lesson.title} placeholder="规则标题" onChange={(e) => onChange({ ...lesson, title: e.target.value })} />
        <textarea aria-label={`教训 ${index + 1} 执行动作`} className="jr-textarea" rows={2} value={lesson.action} placeholder="具体动作 / 公式" onChange={(e) => onChange({ ...lesson, action: e.target.value })} />
      </div>}
    <div className="jr-lesson-side">
      <TradeSelect trades={trades} label={`教训 ${index + 1} 关联交易`} value={lesson.trade_id} onChange={(id) => onChange(withTrade(lesson, id))} />
      {lesson.trade_id && <button type="button" className="jr-chip-btn" onClick={() => onFocusTrade(lesson.trade_id ?? '')}>{tradeLabel(trades, lesson.trade_id) ?? '交易'}<ArrowRight size={13} aria-hidden="true" /></button>}
      <button type="button" className="jr-icon-btn" aria-label={`删除教训 ${index + 1}`} onClick={onRemove}><Trash2 size={14} aria-hidden="true" /></button>
    </div>
  </li>;
}

export function ReviewSection({ conclusion, onChange, review, onFocusTrade, onJumpTrade, zen, ai }: {
  conclusion: DailyConclusion; onChange: (next: DailyConclusion) => void; review: DailyReview; onFocusTrade: (id: string) => void;
  onJumpTrade: (tradeId: string, anchorId: string) => void; zen: boolean; ai: AIBinding;
}) {
  const [cards, setCards] = useState<PatternCard[] | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api.listPatternCards(controller.signal).then(setCards, (reason: unknown) => { if (!isAbort(reason)) setCardError(describeError(reason, '读取形态卡片库')); });
    return () => controller.abort();
  }, []);

  const byId = useMemo(() => new Map([...(review.pattern_cards ?? []), ...(cards ?? [])].map((card) => [card.id, card])), [cards, review.pattern_cards]);
  const linked = conclusion.linked_pattern_i_ds.map((id) => byId.get(id)).filter((card): card is PatternCard => Boolean(card));
  const query = filter.trim().toLowerCase();
  const candidates = (cards ?? []).filter((card) => !query || `${card.title} ${card.category} ${card.summary} ${card.book_name}`.toLowerCase().includes(query));
  const setLesson = (index: number, next: Lesson) => onChange({ ...conclusion, lessons: conclusion.lessons.map((lesson, i) => i === index ? next : lesson) });
  const toggleCard = (id: string) => onChange({
    ...conclusion,
    linked_pattern_i_ds: conclusion.linked_pattern_i_ds.includes(id) ? conclusion.linked_pattern_i_ds.filter((entry) => entry !== id) : [...conclusion.linked_pattern_i_ds, id],
  });

  return <>
    <div className="jr-two-col">
      <AIField ai={ai} k="conclusion.worked_items">
        <ItemsCard title="What Worked · 值得继续复制" tone="good" items={workedItems(conclusion)} trades={review.trades} zen={zen} onFocusTrade={onFocusTrade}
          onChange={(items) => onChange(withItems(conclusion, 'worked', items))} />
      </AIField>
      <AIField ai={ai} k="conclusion.didnt_items">
        <ItemsCard title="What Didn't · 必须修正与漏水点" tone="bad" items={didntItems(conclusion)} trades={review.trades} zen={zen} onFocusTrade={onFocusTrade}
          onChange={(items) => onChange(withItems(conclusion, 'didnt', items))} />
      </AIField>
    </div>

    <div className="jr-subhead">
      <h3 className="jr-h3">Trading Lessons · 下个交易日可执行规则</h3>
      <button type="button" className="jr-chip-btn" onClick={() => onChange({ ...conclusion, lessons: [...conclusion.lessons, { title: '', action: '' }] })}><Plus size={14} aria-hidden="true" />添加教训</button>
    </div>
    <AIField ai={ai} k="conclusion.lessons">
    {conclusion.lessons.length === 0 && <p className="jr-muted jr-empty-line">写成能直接执行的规则或公式，如「手数上限 = floor(单笔风险上限 / (止损点数 × 每点价值))」。</p>}
    <ol className="jr-lessons">
      {conclusion.lessons.map((lesson, index) => <LessonRow key={index} lesson={lesson} index={index} trades={review.trades} zen={zen} onFocusTrade={onFocusTrade}
        onChange={(next) => setLesson(index, next)} onRemove={() => onChange({ ...conclusion, lessons: conclusion.lessons.filter((_, i) => i !== index) })} />)}
    </ol>
    </AIField>

    <AIField ai={ai} k="conclusion.linked_pattern_i_ds">
    <article className="jr-panel jr-patterns-card">
      <div className="jr-subhead">
        <h3 className="jr-h3"><BookMarked size={16} aria-hidden="true" /> 标准形态 / 原书战法依据</h3>
        <span className="jr-muted">紫标 = 原书明确观点（书名 · 章节 · 印刷页 / PDF 页）；灰标 = 个人实战推论</span>
        <button type="button" className="jr-chip-btn" aria-expanded={picking} onClick={() => setPicking(!picking)}>{picking ? '完成' : <><Plus size={14} aria-hidden="true" />关联卡片</>}</button>
      </div>
      {cardError && <Notice tone="error">{cardError}</Notice>}
      {picking && <div className="jr-picker">
        <label className="jr-search"><Search size={15} aria-hidden="true" /><input type="search" aria-label="搜索形态卡片" placeholder="搜索标题 / 分类 / 书名…" value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
        {cards && cards.length === 0 && <p className="jr-muted">卡片库为空，请先在「设置与数据中心 → 标准形态 / 原书卡片库」录入。</p>}
        <ul className="jr-picker-list">{candidates.map((card) => <li key={card.id}>
          <label className="jr-check">
            <input type="checkbox" checked={conclusion.linked_pattern_i_ds.includes(card.id)} onChange={() => toggleCard(card.id)} />
            <span><span className={`jr-src ${card.is_book_explicit ? 'is-book' : 'is-mine'}`}>{card.is_book_explicit ? '原书' : '推论'}</span> {card.title}<small>{card.category}{card.book_name && ` · 《${card.book_name}》`}</small></span>
          </label>
        </li>)}</ul>
      </div>}
      {linked.length === 0 ? <p className="jr-muted jr-empty-line">尚未关联依据卡片。</p>
        : <ul className="jr-pattern-list">{linked.map((card) => <PatternCardView key={card.id} card={card} onRemove={() => toggleCard(card.id)} />)}</ul>}
    </article>
    </AIField>

    <AIField ai={ai} k="conclusion.reflection_prompts">
      <ReflectionPrompts prompts={conclusion.reflection_prompts ?? []} trades={review.trades} zen={zen} onJumpTrade={onJumpTrade}
        onChange={(reflection_prompts) => onChange({ ...conclusion, reflection_prompts })} />
    </AIField>
  </>;
}

/* ---------------- 06 SCRATCHPAD ---------------- */

export function ScratchpadSection({ markdown, onChange, onZoom }: { markdown: string; onChange: (value: string) => void; onZoom: (src: string, title: string) => void }) {
  return <NoteEditor label="随手记（Markdown · 实时预览）" value={markdown} onChange={onChange} rows={14} layout="split"
    onImage={onZoom} placeholder={'盘中想到的、看到的、明天要验证的……\n\nCtrl+V / ⌘V 直接粘贴截图，自动插入 ![截图](/api/v1/attachments/<id>)'} />;
}

export function unitValue(unit: Unit, net: string, r: string | null, zen: boolean) {
  return unit === 'R' && r != null ? rText(r) : money(net, zen, true);
}

export { toneClass };
