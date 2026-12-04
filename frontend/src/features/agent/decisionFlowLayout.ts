import type { AgentTerminalVerdict, AgentTraceNode } from '../../contracts/types';
import { answerSide } from './agentLabels';

/*
 * Top-down binary decision flow. Each traced node sits one row below the previous one; the taken path leaves
 * to the right for 是 / 通过 and to the left for 否 (straight down for 中性 / 不适用). The untaken side gets a dim
 * ghost node (alt_label) on a dashed edge. A band separates the stage-1 gates from the stage-2 strategy nodes.
 */

export const NODE_W = 168;
export const NODE_H = 46;
export const ROW = 92;
export const DX = 120;
const PAD = 28;

export type FlowNodeKind = 'step' | 'alt' | 'terminal';
export interface FlowNode {
  id: string; kind: FlowNodeKind; x: number; y: number; index: number;
  title: string; answer: string; phase: AgentTraceNode['phase'] | null; source: AgentTraceNode | null;
}
export interface FlowEdge { id: string; from: string; to: string; d: string; taken: boolean; label: string; step: number }
export interface FlowBand { y: number; label: string }
export interface FlowLayout {
  nodes: FlowNode[]; edges: FlowEdge[]; band: FlowBand | null;
  viewBox: { x: number; y: number; w: number; h: number };
  /** Number of taken steps (nodes on the taken path including the terminal); the animation runs 0..steps. */
  steps: number;
}

/** Cubic Bézier from the bottom of one node to the top of the next. */
export function edgePath(x1: number, y1: number, x2: number, y2: number): string {
  const top = y1 + NODE_H / 2, bottom = y2 - NODE_H / 2, mid = (top + bottom) / 2;
  return `M ${x1} ${top} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${bottom}`;
}

export function layoutDecisionFlow(gates: readonly AgentTraceNode[], strategy: readonly AgentTraceNode[],
  terminal: AgentTerminalVerdict | null, shortCircuited: boolean): FlowLayout {
  const trace = [...gates, ...strategy];
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  let x = 0;
  let band: FlowBand | null = null;
  trace.forEach((node, index) => {
    const y = index * ROW;
    const id = `n${index}:${node.node_id}`;
    nodes.push({ id, kind: 'step', x, y, index, title: node.title || node.question, answer: node.answer, phase: node.phase, source: node });
    const side = answerSide(node.answer, node.passed);
    if (side !== 0) {
      const altId = `alt${index}:${node.node_id}`;
      const ax = x - side * DX, ay = y + ROW;
      nodes.push({ id: altId, kind: 'alt', x: ax, y: ay, index, title: node.alt_label || (side > 0 ? '否 · 未走' : '是 · 未走'), answer: '', phase: node.phase, source: node });
      edges.push({ id: `e-${altId}`, from: id, to: altId, d: edgePath(x, y, ax, ay), taken: false, label: side > 0 ? '否' : '是', step: index });
    }
    const next = trace[index + 1];
    if (next && node.phase === 'GATE' && next.phase === 'STRATEGY') band = { y: y + ROW / 2, label: '阶段一 → 阶段二' };
    x += side * DX;
  });
  const lastGate = gates.length - 1;
  if (shortCircuited && strategy.length === 0 && gates.length > 0) band = { y: lastGate * ROW + ROW / 2, label: '阶段二已本地短路' };
  const steps = trace.length + (terminal ? 1 : 0);
  if (terminal) {
    const y = trace.length * ROW + (band && strategy.length === 0 ? ROW / 3 : 0);
    const id = `terminal:${terminal.node_id}`;
    nodes.push({ id, kind: 'terminal', x, y, index: trace.length, title: terminal.label, answer: terminal.outcome, phase: null, source: null });
  }
  // Taken edges: each step node to the next taken node (the terminal included).
  const taken = nodes.filter((n) => n.kind !== 'alt');
  for (let i = 0; i + 1 < taken.length; i += 1) {
    const a = taken[i], b = taken[i + 1];
    if (!a || !b) continue;
    const src = a.source;
    edges.push({ id: `e-${a.id}`, from: a.id, to: b.id, d: edgePath(a.x, a.y, b.x, b.y), taken: true, label: src ? src.answer : '', step: i });
  }
  const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
  const minX = Math.min(0, ...xs) - NODE_W / 2 - PAD, maxX = Math.max(0, ...xs) + NODE_W / 2 + PAD;
  const minY = -NODE_H / 2 - PAD, maxY = Math.max(0, ...ys) + NODE_H / 2 + PAD;
  return { nodes, edges, band, steps, viewBox: { x: minX, y: minY, w: maxX - minX, h: maxY - minY } };
}
