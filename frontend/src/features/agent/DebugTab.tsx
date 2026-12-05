import { useState } from 'react';
import { Copy } from 'lucide-react';
import type { AgentContextPreview, AgentHTFSummary, AgentRunDetail } from '../../contracts/types';
import { CloseOutcomePill } from '../../components/trade/CloseOutcomePill';
import { agentPrice, maskPrices, redactDeep } from './privacy';
import type { JsonValue } from './privacy';

/** Serialises a DTO for the clipboard; zen mode masks prices deeply first. */
function redactedJson(value: unknown, zen: boolean): string {
  // SAFETY: run DTOs and prompt texts are plain JSON from the API.
  return JSON.stringify(redactDeep(JSON.parse(JSON.stringify(value)) as JsonValue, zen), null, 2);
}

function HTFTable({ items, zen }: { items: readonly AgentHTFSummary[]; zen: boolean }) {
  if (items.length === 0) return null;
  return (
    <div className="ag-table-wrap">
      <table className="ag-table" data-testid="agent-debug-htf">
        <caption className="ag-sr">挂载的多周期摘要</caption>
        <thead><tr><th scope="col">周期</th><th scope="col">状态</th><th scope="col">结构</th><th scope="col">EMA</th><th scope="col">收盘</th><th scope="col">支撑</th><th scope="col">阻力</th></tr></thead>
        <tbody>{items.map((h) => <tr key={`${h.role}-${h.interval}`}>
          <td className="ag-mono">{h.interval} · {h.role === 'TREND' ? '趋势' : '背景'}</td>
          <td>{h.status === 'READY' ? `${h.closed_bar_count} 根` : '缺缓存'}</td>
          <td>{maskPrices(h.swing_structure ?? '—', zen)}</td><td>{maskPrices(h.ema_relation ?? '—', zen)}</td>
          <td className="ag-mono">{agentPrice(h.latest_close, zen)}</td>
          <td className="ag-mono">{agentPrice(h.nearest_support, zen)}</td><td className="ag-mono">{agentPrice(h.nearest_resistance, zen)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  );
}

/** 上下文与调试: mounted HTF / playbook / knowledge / cases, per-stage timing and retries, prompts, and copy actions. */
export function DebugTab({ detail, preview, zen }: { detail: AgentRunDetail | null; preview: AgentContextPreview | null; zen: boolean }) {
  const [copied, setCopied] = useState<string | null>(null);
  if (!detail) {
    return <div className="ag-debug">
      <p className="ag-empty">载入或完成一次分析后，可查看动态挂载清单、各阶段耗时与原始提示词。</p>
      {preview && preview.htf_context.length > 0 && <section className="ag-mount"><h3>当前多周期摘要（预览）</h3><HTFTable items={preview.htf_context} zen={zen} /></section>}
    </div>;
  }
  const ctx = detail.mounted_context;
  const totalMs = detail.debug_stages.reduce((sum, s) => sum + s.duration_ms, 0);
  const retries = detail.debug_stages.reduce((sum, s) => sum + s.retry_count, 0);

  async function copy(label: string, value: unknown) {
    const text = typeof value === 'string' ? maskPrices(value, zen) : redactedJson(value, zen);
    try { await navigator.clipboard.writeText(text); setCopied(zen ? `已复制${label}（价格已脱敏）` : `已复制${label}`); } catch { setCopied('复制失败：浏览器拒绝访问剪贴板'); }
  }

  return (
    <div className="ag-debug">
      <section className="ag-mount" data-testid="agent-mounted-context">
        <h3>本次动态挂载清单</h3>
        <dl>
          <div><dt>我的交易系统</dt><dd>{ctx.playbook_active ? <>已激活 · {maskPrices(ctx.playbook_name || '未命名', zen)}</> : '未启用（按中性结构规则运行）'}</dd></div>
          <div><dt>多周期背景</dt><dd>{detail.htf_context.length ? detail.htf_context.map((h) => `${h.interval}${h.status === 'MISSING' ? '（缺）' : ''}`).join(' · ') : '未挂载'}</dd></div>
          <div><dt>本地知识库</dt><dd>{ctx.knowledge_snippets.length ? `${ctx.knowledge_snippets.length} 条切片` : '未命中'}</dd></div>
          <div><dt>同品种历史案例</dt><dd>{ctx.experience_cases.length ? `${ctx.experience_cases.length} 笔` : '未命中'}</dd></div>
          <div><dt>数据源</dt><dd>{detail.data_source === 'LOCAL' ? '本地缓存' : '公开行情'}{detail.data_delayed ? ` · 延迟 ~${Math.max(1, Math.round(detail.data_lag_seconds / 60))}m` : ''}</dd></div>
        </dl>
        {ctx.playbook_focus_excerpt && <p className="ag-quote">{maskPrices(ctx.playbook_focus_excerpt, zen)}</p>}
        {ctx.knowledge_snippets.length > 0 && <ul className="ag-mount-list">{ctx.knowledge_snippets.map((k) => <li key={k.id}><b>{maskPrices(k.title, zen)}</b><span>{maskPrices(k.excerpt, zen)}</span></li>)}</ul>}
        {ctx.experience_cases.length > 0 && <ul className="ag-mount-list">{ctx.experience_cases.map((c) => <li key={c.trade_id}>
          <b>{c.trading_day} {c.symbol} {c.direction === 'LONG' ? '多' : '空'}</b><CloseOutcomePill value={c.close_outcome} size="sm" />
          <span>{c.realized_r === null || c.realized_r === undefined ? '' : `${c.realized_r}R · `}{maskPrices(c.summary, zen)}</span></li>)}</ul>}
      </section>
      <HTFTable items={detail.htf_context} zen={zen} />
      <div className="ag-debug-bar">
        <span className="ag-quiet" data-testid="agent-debug-timing">共 {detail.debug_stages.length} 个阶段 · 耗时 {(totalMs / 1000).toFixed(1)} s · 重试 {retries} 次</span>
        <span className="ag-spacer" />
        <button type="button" className="ag-btn" onClick={() => void copy(' JSON', detail)} data-testid="agent-copy-json"><Copy size={14} aria-hidden="true" />一键复制 JSON</button>
        {copied && <span role="status" className="ag-quiet">{copied}</span>}
      </div>
      <h3 className="shell-sr-only">模型调用分阶段原始记录</h3>
      {detail.debug_stages.length === 0 && <p className="ag-empty">本次运行没有记录调试信息。</p>}
      {detail.debug_stages.map((stage, i) => <details key={`${stage.stage}-${i}`} className="ag-debug-stage">
        <summary><b>{stage.stage}</b> · 重试 {stage.retry_count} 次 · {(stage.duration_ms / 1000).toFixed(1)} s{stage.validation_note && <> · {maskPrices(stage.validation_note, zen)}</>}</summary>
        {([['System Prompt', stage.system_prompt], ['User Prompt（含几何特征表）', stage.user_prompt], ['Reasoning', stage.raw_reasoning], ['Raw Response', stage.raw_response]] as const)
          .map(([title, text]) => text ? <section key={title}><h4>{title}
            <button type="button" className="ag-link" onClick={() => void copy(` ${title}`, text)}>复制</button></h4><pre>{maskPrices(text, zen)}</pre></section> : null)}
      </details>)}
    </div>
  );
}
