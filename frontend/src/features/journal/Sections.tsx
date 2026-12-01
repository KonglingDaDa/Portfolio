import { useEffect, useId, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, BookMarked, Check, ChevronsRight, Gauge, Pencil, Plus, Quote, Search, Trash2, TrendingUp, X } from 'lucide-react';
import { api } from '../../contracts/api';
import { InfoTip } from '../../components/ui/InfoTip';
import type {
  DailyConclusion, DailyExecution, DailyOverview, DailyReview, ExecutionNote, Lesson, MarketPhase, PatternCard, TradeDetail, Unit,
} from '../../contracts/types';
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

function PhaseCard({ phase, index, onChange, onRemove }: { phase: MarketPhase; index: number; onChange: (next: MarketPhase) => void; onRemove: () => void }) {
  const [editing, setEditing] = useState(!phase.title && !phase.narrative);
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
  if (editing) {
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
      <h4>{phase.title || '未命名阶段'}</h4>
      <button type="button" className="jr-icon-btn" aria-label={`编辑阶段 ${index + 1}`} onClick={() => setEditing(true)}><Pencil size={14} aria-hidden="true" /></button>
    </div>
    <p className="jr-phase-meta">
      {time && <span>{time}</span>}{bars && <span>{bars}</span>}{biasLabel && <span className="jr-phase-bias">{biasLabel}</span>}
      {phase.measured_move_target && <span>MM {numText(phase.measured_move_target, 2)}</span>}
    </p>
    <p className="jr-phase-text">{phase.narrative || <span className="jr-muted">（暂无描述）</span>}</p>
  </li>;
}

export function OverviewSection({ overview, onChange, review, zen }: {
  overview: DailyOverview; onChange: (next: DailyOverview) => void; review: DailyReview; zen: boolean;
}) {
  const best = review.trades.find((trade) => trade.id === review.performance.best_trade_id);
  const dist = review.execution_grades;
  return <>
    <div className="jr-overview">
      <div className="jr-summary-card">
        <label className="jr-field-label jr-summary-label" htmlFor="jr-exec-summary"><Quote size={15} aria-hidden="true" />Executive Summary · 一句话总结</label>
        <textarea id="jr-exec-summary" className="jr-quote" rows={5} value={overview.executive_summary}
          placeholder="今天做对了什么、错在哪里、下个交易日第一条执行规则是什么。"
          onChange={(event) => onChange({ ...overview, executive_summary: event.target.value })} />
        <PnLSequence values={review.performance.pnl_sequence} zen={zen} />
      </div>
      <div className="jr-diag-cards">
        <article className="jr-diag jr-diag-edge">
          <header><TrendingUp size={15} aria-hidden="true" /><span className="jr-diag-tag">EDGE</span><span>今天的优势</span></header>
          <textarea aria-label="EDGE 今天的优势" rows={3} value={overview.edge_note} placeholder={best ? `${best.setup_tags[0] ?? best.symbol} · ${money(best.net_pnl, zen, true)}` : '最有效的 Setup / 行为'}
            onChange={(event) => onChange({ ...overview, edge_note: event.target.value })} />
        </article>
        <article className="jr-diag jr-diag-danger">
          <header><AlertTriangle size={15} aria-hidden="true" /><span className="jr-diag-tag">DANGER</span><span>今天的风险</span></header>
          <textarea aria-label="DANGER 今天的风险" rows={3} value={overview.danger_note} placeholder="暂无明确发现"
            onChange={(event) => onChange({ ...overview, danger_note: event.target.value })} />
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
    {overview.market_phases.length === 0
      ? <p className="jr-muted jr-empty-line">按时间与 K 线编号记录大盘怎么走、每个阶段在干嘛（如 Bar 1–8 低开假突破 → Bar 30–81 微通道强趋势）。</p>
      : <ol className="jr-phases">{overview.market_phases.map((phase, index) => <PhaseCard key={index} phase={phase} index={index}
        onChange={(next) => onChange({ ...overview, market_phases: overview.market_phases.map((entry, i) => i === index ? next : entry) })}
        onRemove={() => onChange({ ...overview, market_phases: overview.market_phases.filter((_, i) => i !== index) })} />)}</ol>}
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

export function ExecutionSection({ execution, onChange, review, onFocusTrade }: {
  execution: DailyExecution; onChange: (next: DailyExecution) => void; review: DailyReview; onFocusTrade: (id: string) => void;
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
      {execution.notes.length === 0 && <p className="jr-muted jr-empty-line">如「结构识别与入场时机」「出场与利润保护」「仓位与名义止损匹配」。可用 AI 一键诊断生成草稿。</p>}
      <ul className="jr-notes">
        {execution.notes.map((note, index) => <li key={index} className="jr-note-item">
          <div className="jr-note-top">
            <input aria-label={`评语 ${index + 1} 维度`} className="jr-note-cat" value={note.category} placeholder="维度（如 出场与利润保护）" onChange={(e) => setNote(index, { ...note, category: e.target.value })} />
            <TradeSelect trades={review.trades} label={`评语 ${index + 1} 关联交易`} value={note.trade_id} onChange={(id) => setNote(index, withTrade(note, id))} />
            {note.trade_id && <button type="button" className="jr-chip-btn" onClick={() => onFocusTrade(note.trade_id ?? '')}>{tradeLabel(review.trades, note.trade_id) ?? '交易'}<ArrowRight size={13} aria-hidden="true" /></button>}
            <button type="button" className="jr-icon-btn" aria-label={`删除评语 ${index + 1}`} onClick={() => onChange({ notes: execution.notes.filter((_, i) => i !== index) })}><Trash2 size={14} aria-hidden="true" /></button>
          </div>
          <textarea aria-label={`评语 ${index + 1} 内容`} className="jr-textarea" rows={2} value={note.comment} onChange={(e) => setNote(index, { ...note, comment: e.target.value })} />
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

function ListEditor({ title, tone, items, onChange, placeholder }: { title: string; tone: 'good' | 'bad'; items: string[]; onChange: (next: string[]) => void; placeholder: string }) {
  const [draft, setDraft] = useState('');
  const id = useId();
  return <article className={`jr-list-card is-${tone}`}>
    <h3 className="jr-h3" id={id}>{title}</h3>
    <ul aria-labelledby={id}>
      {items.map((item, index) => <li key={index}>
        <input aria-label={`${title} 第 ${index + 1} 条`} value={item} onChange={(e) => onChange(items.map((entry, i) => i === index ? e.target.value : entry))} />
        <button type="button" className="jr-icon-btn" aria-label={`删除 ${title} 第 ${index + 1} 条`} onClick={() => onChange(items.filter((_, i) => i !== index))}><X size={14} aria-hidden="true" /></button>
      </li>)}
    </ul>
    <form className="jr-inline-form" onSubmit={(event) => { event.preventDefault(); if (draft.trim()) { onChange([...items, draft.trim()]); setDraft(''); } }}>
      <input aria-label={`新增 ${title}`} value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} />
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

export function ReviewSection({ conclusion, onChange, review, onFocusTrade }: {
  conclusion: DailyConclusion; onChange: (next: DailyConclusion) => void; review: DailyReview; onFocusTrade: (id: string) => void;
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
      <ListEditor title="What Worked · 值得复制" tone="good" items={conclusion.what_worked} placeholder="如：拿住了 Second Entry 主波段" onChange={(what_worked) => onChange({ ...conclusion, what_worked })} />
      <ListEditor title="What Didn't · 必须修正" tone="bad" items={conclusion.what_didnt} placeholder="如：趋势转震荡后仍突破追单" onChange={(what_didnt) => onChange({ ...conclusion, what_didnt })} />
    </div>

    <div className="jr-subhead">
      <h3 className="jr-h3">Trading Lessons · 下个交易日可执行规则</h3>
      <button type="button" className="jr-chip-btn" onClick={() => onChange({ ...conclusion, lessons: [...conclusion.lessons, { title: '', action: '' }] })}><Plus size={14} aria-hidden="true" />添加教训</button>
    </div>
    {conclusion.lessons.length === 0 && <p className="jr-muted jr-empty-line">写成能直接执行的规则或公式，如「手数上限 = floor($350 / (止损点数 × $5))」。</p>}
    <ol className="jr-lessons">
      {conclusion.lessons.map((lesson, index) => <li key={index} className="jr-lesson">
        <span className="jr-lesson-no">{index + 1}</span>
        <div className="jr-lesson-body">
          <input aria-label={`教训 ${index + 1} 标题`} className="jr-lesson-title" value={lesson.title} placeholder="规则标题" onChange={(e) => setLesson(index, { ...lesson, title: e.target.value })} />
          <textarea aria-label={`教训 ${index + 1} 执行动作`} className="jr-textarea" rows={2} value={lesson.action} placeholder="具体动作 / 公式" onChange={(e) => setLesson(index, { ...lesson, action: e.target.value })} />
        </div>
        <div className="jr-lesson-side">
          <TradeSelect trades={review.trades} label={`教训 ${index + 1} 关联交易`} value={lesson.trade_id} onChange={(id) => setLesson(index, withTrade(lesson, id))} />
          {lesson.trade_id && <button type="button" className="jr-chip-btn" onClick={() => onFocusTrade(lesson.trade_id ?? '')}>{tradeLabel(review.trades, lesson.trade_id) ?? '交易'}<ArrowRight size={13} aria-hidden="true" /></button>}
          <button type="button" className="jr-icon-btn" aria-label={`删除教训 ${index + 1}`} onClick={() => onChange({ ...conclusion, lessons: conclusion.lessons.filter((_, i) => i !== index) })}><Trash2 size={14} aria-hidden="true" /></button>
        </div>
      </li>)}
    </ol>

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
