import { useState } from 'react';
import type { AgentTerminalVerdict, AgentTraceNode } from '../../contracts/types';
import { PHASE_LABEL, TERMINAL_LABEL } from './agentLabels';
import { nodeFocus } from './barRefs';
import { DecisionFlowCanvas } from './DecisionFlowCanvas';
import type { FocusBars } from './KRefText';
import { maskPrices } from './privacy';

export type TreeMode = 'list' | 'viz';

interface Props {
  gates: readonly AgentTraceNode[]; strategy: readonly AgentTraceNode[]; terminal: AgentTerminalVerdict | null;
  shortCircuited: boolean; zen: boolean;
  mode: TreeMode; onMode: (mode: TreeMode) => void;
  /** Demo replay drives the animation progress (0..steps); null = own play controls. */
  externalProgress: number | null;
  onFocus: FocusBars | null;
}

/** 二元决策树: one tab, two views (路径列表 table + grouped nodes / 动画推演 SVG flow); either one focuses the chart. */
export function TreeTab(props: Props) {
  const { mode, onMode, onFocus, gates, strategy, terminal, shortCircuited, zen, externalProgress } = props;
  const focusNode = (node: AgentTraceNode) => { const f = nodeFocus(node); if (f && onFocus) onFocus(f); };
  return (
    <div className="ag-tree-tab">
      <div className="ix-seg ix-seg-sm ag-tree-modes" role="group" aria-label="决策树视图">
        <button type="button" aria-pressed={mode === 'list'} onClick={() => onMode('list')} data-testid="agent-tree-mode-list">路径列表</button>
        <button type="button" aria-pressed={mode === 'viz'} onClick={() => onMode('viz')} data-testid="agent-tree-mode-viz">动画推演</button>
      </div>
      {mode === 'list'
        ? <TreeList gates={gates} strategy={strategy} terminal={terminal} shortCircuited={shortCircuited} zen={zen} onNode={focusNode} />
        : <DecisionFlowCanvas gates={gates} strategy={strategy} terminal={terminal} shortCircuited={shortCircuited} zen={zen}
          externalProgress={externalProgress} onPickNode={focusNode} />}
    </div>
  );
}

interface ListProps {
  gates: readonly AgentTraceNode[]; strategy: readonly AgentTraceNode[]; terminal: AgentTerminalVerdict | null;
  shortCircuited: boolean; zen: boolean; onNode: (node: AgentTraceNode) => void;
}

const nodeKey = (phase: string, index: number, node: AgentTraceNode) => `${phase}-${index}-${node.node_id}`;

/** 路径列表: terminal banner, a 6-column path replay table (row click opens the node below and focuses its bars), grouped nodes. */
function TreeList({ gates, strategy, terminal, shortCircuited, zen, onNode }: ListProps) {
  const [focus, setFocus] = useState<string | null>(null);
  const rows = [...gates.map((n, i) => ({ n, key: nodeKey('GATE', i, n) })), ...strategy.map((n, i) => ({ n, key: nodeKey('STRATEGY', i, n) }))];
  if (rows.length === 0 && !terminal) return <p className="ag-empty">分析完成后，这里列出逐步判定的二元决策路径。</p>;

  const byKey = new Map(rows.map((r) => [r.key, r.n]));
  const reveal = (key: string) => {
    setFocus(key);
    const node = byKey.get(key);
    if (node) onNode(node);
    requestAnimationFrame(() => {
      const el = document.getElementById(`ag-node-${key}`);
      el?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      el?.querySelector('summary')?.focus({ preventScroll: true });
    });
  };

  return (
    <div className="ag-tree">
      {terminal && <p className={`ag-terminal is-${terminal.outcome}`} data-testid="agent-terminal">
        <b>终点 · {TERMINAL_LABEL[terminal.outcome]}</b>{maskPrices(terminal.label, zen)}
      </p>}
      <div className="ag-table-wrap">
        <table className="ag-table">
          <caption className="ag-sr">决策路径回放，点击一行定位下方节点</caption>
          <thead><tr><th scope="col">步</th><th scope="col">阶段</th><th scope="col">节点</th><th scope="col">判定</th><th scope="col">K线依据</th><th scope="col">理由</th></tr></thead>
          <tbody>{rows.map(({ n, key }, i) => <tr key={key} className={focus === key ? 'is-focused' : undefined} onClick={() => reveal(key)}>
            <td className="ag-num"><button type="button" className="ag-link" onClick={(e) => { e.stopPropagation(); reveal(key); }}
              aria-label={`定位第 ${i + 1} 步节点`}>{i + 1}</button></td>
            <td>{n.phase === 'GATE' ? '闸门' : '策略'}</td>
            <td>{maskPrices(n.title, zen)}</td>
            <td><span className={`ag-answer is-${n.passed ? 'pass' : 'fail'}`}>{n.answer}</span></td>
            <td className="ag-mono">{n.bar_range || '—'}</td>
            <td className="ag-reason-cell">{maskPrices(n.reason, zen)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {(['GATE', 'STRATEGY'] as const).map((phase) => {
        const list = phase === 'GATE' ? gates : strategy;
        if (list.length === 0 && !(phase === 'STRATEGY' && shortCircuited)) return null;
        return <section key={phase} className="ag-tree-group"><h3>{PHASE_LABEL[phase]}</h3>
          {phase === 'STRATEGY' && shortCircuited && list.length === 0 && <p className="ag-warn">阶段一判定等待，阶段二已本地短路，未调用模型。</p>}
          {list.map((n, i) => {
            const key = nodeKey(phase, i, n);
            return <details key={key} id={`ag-node-${key}`} className={`ag-tree-node${focus === key ? ' is-focused' : ''}`} open={focus === key || undefined}>
              <summary><span className={`ag-answer is-${n.passed ? 'pass' : 'fail'}`}>{n.answer}</span>{maskPrices(n.title, zen)}</summary>
              <dl>
                {n.question && <div><dt>问题</dt><dd>{maskPrices(n.question, zen)}</dd></div>}
                <div><dt>理由</dt><dd>{maskPrices(n.reason, zen) || '—'}</dd></div>
                {n.bar_range && <div><dt>K 线区间</dt><dd className="ag-mono">{n.bar_range}</dd></div>}
                {n.alt_label && <div><dt>另一分支</dt><dd>{maskPrices(n.alt_label, zen)}</dd></div>}
              </dl>
            </details>;
          })}
        </section>;
      })}
    </div>
  );
}
