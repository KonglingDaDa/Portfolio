import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDown, ExternalLink, Loader2, RotateCcw, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { ExternalContextItem, Lesson, ReviewItem } from '../../../contracts/types';
import { AIText, maskDollars } from './AIText';
import './aiAudit.css';

/** Result shape shared by the analytics leak audit and the stock blind-spot audit. */
export interface AuditView {
  summary: string;
  findings: ReviewItem[];
  lessons?: Lesson[];
  sources?: ExternalContextItem[];
  zen_redacted: boolean;
  insufficient_evidence: boolean;
}

export type AuditState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'done'; view: AuditView; stale: boolean };

interface Props {
  title: string;
  scope: ReactNode;
  state: AuditState;
  zen: boolean;
  findingsTitle: string;
  lessonsTitle?: string;
  onRerun: () => void;
  onClose: () => void;
  onOpenTrade?: ((tradeId: string) => void) | undefined;
}

const dateFmt = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/New_York' });
function day(ts: string | null) {
  if (!ts) return '';
  const at = new Date(ts);
  return Number.isNaN(at.getTime()) ? '' : dateFmt.format(at);
}

function host(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

/**
 * Obsidian diagnostic panel for AI audits. Collapsible and closable; every AI string goes
 * through AIText so dollar figures are masked in Zen mode even when the run itself was not.
 */
export function AuditReport({ title, scope, state, zen, findingsTitle, lessonsTitle, onRerun, onClose, onOpenTrade }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const bodyId = useId();
  const headingId = useId();
  const view = state.status === 'done' ? state.view : null;
  const busy = state.status === 'loading';

  return (
    <section className="hero-scope ai-audit" aria-labelledby={headingId} aria-busy={busy}>
      <header className="ai-audit-head">
        <button type="button" className="ai-audit-toggle" aria-expanded={!collapsed} aria-controls={bodyId} onClick={() => setCollapsed((v) => !v)}>
          <Sparkles size={16} aria-hidden="true" />
          <h2 id={headingId}>{title}</h2>
          <ChevronDown size={15} aria-hidden="true" className="ai-audit-chev" />
        </button>
        <div className="ai-audit-badges">
          {view?.zen_redacted && <span className="ai-badge ai-badge--zen" title="外发给模型的数据已剥离金额、价格与手数，仅含比率与 R 倍数"><ShieldCheck size={12} aria-hidden="true" />隐私脱敏比率模式</span>}
          {view?.insufficient_evidence && <span className="ai-badge ai-badge--warn">样本不足</span>}
          {state.status === 'done' && state.stale && <span className="ai-badge ai-badge--warn">筛选已变更</span>}
          <span className="ai-audit-scope">{scope}</span>
        </div>
        <div className="ai-audit-tools">
          <button type="button" className="ai-audit-btn" disabled={busy} onClick={onRerun}>
            {busy ? <Loader2 size={13} className="ai-spin" aria-hidden="true" /> : <RotateCcw size={13} aria-hidden="true" />}{busy ? '体检中…' : '重新体检'}
          </button>
          <button type="button" className="ai-audit-icon" aria-label="关闭体检报告" onClick={onClose}><X size={15} aria-hidden="true" /></button>
        </div>
      </header>

      <div id={bodyId} className="ai-audit-body" hidden={collapsed}>
        {state.status === 'loading' && <div className="ai-audit-pending" role="status">
          <Loader2 size={16} className="ai-spin" aria-hidden="true" />Go 引擎核算证据 → 模型成稿中，推理模型可能需要 30–90 秒…
        </div>}
        {state.status === 'error' && <p className="ai-audit-error" role="alert">{state.message}</p>}
        {view && <>
          {state.status === 'done' && state.stale && <p className="ai-audit-note">筛选条件已变更，以下结论基于上一次筛选；点「重新体检」获取当前范围结果。</p>}
          {view.insufficient_evidence && <p className="ai-audit-note">样本量不足以下确定性结论，以下仅供参考；扩大区间或补录复盘标签后再体检。</p>}
          <p className="ai-audit-summary"><AIText text={view.summary || '（模型未给出总结）'} zen={zen} /></p>
          <div className={`ai-audit-grid${view.lessons ? '' : ' is-single'}`}>
            <div className="ai-audit-col">
              <h3>{findingsTitle}<em>{view.findings.length}</em></h3>
              {view.findings.length === 0 ? <p className="ai-audit-empty">未发现明显问题。</p> : <ol className="ai-audit-list">
                {view.findings.map((f, i) => <li key={`${f.title}-${i}`}>
                  <b><AIText text={f.title} zen={zen} /></b>
                  {f.detail && <p><AIText text={f.detail} zen={zen} /></p>}
                  {f.trade_id && onOpenTrade && <button type="button" className="ai-audit-link" onClick={() => onOpenTrade(f.trade_id ?? '')}>查看对应交易 →</button>}
                </li>)}
              </ol>}
            </div>
            {view.lessons && <div className="ai-audit-col ai-audit-col--rules">
              <h3>{lessonsTitle ?? '下一周期规则'}<em>{view.lessons.length}</em></h3>
              {view.lessons.length === 0 ? <p className="ai-audit-empty">暂无新增规则。</p> : <ol className="ai-audit-list ai-audit-rules">
                {view.lessons.map((l, i) => <li key={`${l.title}-${i}`}>
                  <b><AIText text={l.title} zen={zen} /></b>
                  {l.action && <p><AIText text={l.action} zen={zen} /></p>}
                  {l.trade_id && onOpenTrade && <button type="button" className="ai-audit-link" onClick={() => onOpenTrade(l.trade_id ?? '')}>查看出处交易 →</button>}
                </li>)}
              </ol>}
            </div>}
          </div>
          {view.sources && view.sources.length > 0 && <div className="ai-audit-sources">
            <h3>外部公告与资料摘要<em>{view.sources.length}</em></h3>
            <ul>
              {view.sources.map((s, i) => <li key={`${s.url}-${i}`}>
                <a href={s.url} target="_blank" rel="noopener noreferrer">{s.title || host(s.url) || s.url}<ExternalLink size={11} aria-hidden="true" /></a>
                <small>{[s.source || host(s.url), day(s.published_at) && `发布 ${day(s.published_at)}`, day(s.cutoff_at) && `截至 ${day(s.cutoff_at)} ET`].filter(Boolean).join(' · ')}</small>
                {s.content && <p>{zen ? maskDollars(s.content) : s.content}</p>}
              </li>)}
            </ul>
          </div>}
          <p className="ai-audit-foot">AI 结论仅为纪律与结构体检，不构成交易建议；数字以 Go 引擎核算为准。</p>
        </>}
      </div>
    </section>
  );
}
