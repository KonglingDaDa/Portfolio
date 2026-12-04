import { useState } from 'react';
import { Copy } from 'lucide-react';
import type { AgentRunDetail } from '../../contracts/types';
import { CloseOutcomePill } from '../../components/trade/CloseOutcomePill';
import { maskPrices, redactDeep } from './privacy';
import type { JsonValue } from './privacy';

/** 原始与调试: what this run mounted (local system, knowledge snippets, same-interval cases) and every stage's prompts. */
export function DebugTab({ detail, zen }: { detail: AgentRunDetail | null; zen: boolean }) {
  const [copied, setCopied] = useState<string | null>(null);
  if (!detail) return <p className="ag-empty">载入或完成一次分析后，可查看动态挂载清单与原始提示词。</p>;
  const ctx = detail.mounted_context;

  async function copy() {
    if (!detail) return;
    // SAFETY: the run DTO is plain JSON from the API.
    const json = JSON.stringify(redactDeep(JSON.parse(JSON.stringify(detail)) as JsonValue, zen), null, 2);
    try { await navigator.clipboard.writeText(json); setCopied(zen ? '已复制（价格已脱敏）' : '已复制 JSON'); } catch { setCopied('复制失败：浏览器拒绝访问剪贴板'); }
  }

  return (
    <div className="ag-debug">
      <section className="ag-mount" data-testid="agent-mounted-context">
        <h4>本次动态挂载清单</h4>
        <dl>
          <div><dt>我的交易系统</dt><dd>{ctx.playbook_active ? <>已激活 · {maskPrices(ctx.playbook_name || '未命名', zen)}</> : '未启用（按中性结构规则运行）'}</dd></div>
          <div><dt>本地知识库</dt><dd>{ctx.knowledge_snippets.length ? `${ctx.knowledge_snippets.length} 条切片` : '未命中'}</dd></div>
          <div><dt>同品种历史案例</dt><dd>{ctx.experience_cases.length ? `${ctx.experience_cases.length} 笔` : '未命中'}</dd></div>
        </dl>
        {ctx.playbook_focus_excerpt && <p className="ag-quote">{maskPrices(ctx.playbook_focus_excerpt, zen)}</p>}
        {ctx.knowledge_snippets.length > 0 && <ul className="ag-mount-list">{ctx.knowledge_snippets.map((k) => <li key={k.id}><b>{maskPrices(k.title, zen)}</b><span>{maskPrices(k.excerpt, zen)}</span></li>)}</ul>}
        {ctx.experience_cases.length > 0 && <ul className="ag-mount-list">{ctx.experience_cases.map((c) => <li key={c.trade_id}>
          <b>{c.trading_day} {c.symbol} {c.direction === 'LONG' ? '多' : '空'}</b><CloseOutcomePill value={c.close_outcome} size="sm" />
          <span>{c.realized_r != null ? `${c.realized_r}R · ` : ''}{maskPrices(c.summary, zen)}</span></li>)}</ul>}
      </section>
      <div className="ag-debug-bar">
        <button type="button" className="ag-btn" onClick={() => void copy()} data-testid="agent-copy-json"><Copy size={14} aria-hidden="true" />一键复制 JSON</button>
        {copied && <span role="status" className="ag-quiet">{copied}</span>}
      </div>
      {detail.debug_stages.length === 0 && <p className="ag-empty">本次运行没有记录调试信息。</p>}
      {detail.debug_stages.map((stage, i) => <details key={`${stage.stage}-${i}`} className="ag-debug-stage">
        <summary><b>{stage.stage}</b> · 重试 {stage.retry_count} 次 · {(stage.duration_ms / 1000).toFixed(1)} s{stage.validation_note && <> · {maskPrices(stage.validation_note, zen)}</>}</summary>
        {([['System Prompt', stage.system_prompt], ['User Prompt（含几何特征表）', stage.user_prompt], ['Reasoning', stage.raw_reasoning], ['Raw Response', stage.raw_response]] as const)
          .map(([title, text]) => text ? <section key={title}><h5>{title}</h5><pre>{maskPrices(text, zen)}</pre></section> : null)}
      </details>)}
    </div>
  );
}
