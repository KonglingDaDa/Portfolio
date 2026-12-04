import { useState } from 'react';
import type { AgentTerminalVerdict, AgentTraceNode } from '../../contracts/types';
import { PHASE_LABEL, TERMINAL_LABEL } from './agentLabels';
import { maskPrices } from './privacy';

interface Props {
  gates: readonly AgentTraceNode[]; strategy: readonly AgentTraceNode[]; terminal: AgentTerminalVerdict | null;
  shortCircuited: boolean; zen: boolean;
}

const nodeKey = (phase: string, index: number, node: AgentTraceNode) => `${phase}-${index}-${node.node_id}`;

/** 二元决策树: terminal banner, a 6-column path replay table (row click opens the node below), grouped node tree. */
export function TreeTab({ gates, strategy, terminal, shortCircuited, zen }: Props) {
  const [focus, setFocus] = useState<string | null>(null);
  const rows = [...gates.map((n, i) => ({ n, key: nodeKey('GATE', i, n) })), ...strategy.map((n, i) => ({ n, key: nodeKey('STRATEGY', i, n) }))];
  if (rows.length === 0 && !terminal) return <p className="ag-empty">分析完成后，这里列出逐步判定的二元决策路径。</p>;

  const reveal = (key: string) => {
    setFocus(key);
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
        return <section key={phase} className="ag-tree-group"><h4>{PHASE_LABEL[phase]}</h4>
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
