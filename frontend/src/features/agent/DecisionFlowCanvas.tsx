import { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Pause, Play, RotateCcw } from 'lucide-react';
import type { AgentTerminalVerdict, AgentTraceNode } from '../../contracts/types';
import { NODE_H, NODE_W, layoutDecisionFlow } from './decisionFlowLayout';
import type { FlowNode } from './decisionFlowLayout';
import { maskPrices } from './privacy';

const STEP_MS = 700;
const reducedMotion = () => typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

interface Props {
  gates: readonly AgentTraceNode[]; strategy: readonly AgentTraceNode[]; terminal: AgentTerminalVerdict | null;
  shortCircuited: boolean; zen: boolean;
  /** Demo replay drives the progress from outside (0..steps); null = own play controls. */
  externalProgress?: number | null;
  /** Called with the traced node when a step node is picked (drives the chart bar focus). */
  onPickNode?: ((node: AgentTraceNode) => void) | null;
}

/**
 * Top-down binary decision flow (SVG + requestAnimationFrame). 是 / 通过 branch right, 否 left; the untaken side
 * is a dim dashed ghost. Particles flow along taken Bézier edges; the terminal node breathes. With reduced motion
 * the flow is drawn complete and still, and particles / pulse are off.
 */
export function DecisionFlowCanvas({ gates, strategy, terminal, shortCircuited, zen, externalProgress = null, onPickNode = null }: Props) {
  const layout = useMemo(() => layoutDecisionFlow(gates, strategy, terminal, shortCircuited), [gates, strategy, terminal, shortCircuited]);
  const reduced = reducedMotion();
  const [progress, setProgress] = useState(() => (reduced ? layout.steps : 0));
  const [playing, setPlaying] = useState(!reduced);
  const [picked, setPicked] = useState<FlowNode | null>(null);
  const [fit, setFit] = useState(0);
  const frame = useRef(0);
  const shown = externalProgress ?? progress;

  // New trace → restart (or show it complete under reduced motion).
  useEffect(() => { setProgress(reduced ? layout.steps : 0); setPlaying(!reduced); setPicked(null); }, [layout, reduced]);

  useEffect(() => {
    if (!playing || externalProgress !== null) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = now - last; last = now;
      setProgress((p) => {
        const next = Math.min(layout.steps, p + dt / STEP_MS);
        if (next >= layout.steps) setPlaying(false);
        return next;
      });
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [playing, layout.steps, externalProgress]);

  const nodeVisible = (n: FlowNode) => shown >= n.index + (n.kind === 'alt' ? 0.6 : 0);
  const edgeVisible = (step: number) => shown >= step + 0.4;
  const { x, y, w, h } = layout.viewBox;
  const empty = layout.nodes.length === 0;
  const done = shown >= layout.steps;

  return (
    <div className="ag-flow" data-testid="agent-flow-canvas">
      <div className="ag-flow-bar" role="toolbar" aria-label="推演控制">
        <button type="button" className="ag-btn" disabled={empty || externalProgress !== null}
          onClick={() => { if (done) setProgress(0); setPlaying((v) => !v); }} data-testid="agent-flow-play">
          {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}{playing ? '暂停' : '播放推演'}
        </button>
        <button type="button" className="ag-btn" disabled={empty || externalProgress !== null} onClick={() => { setProgress(0); setPlaying(!reduced); if (reduced) setProgress(layout.steps); }}>
          <RotateCcw size={14} aria-hidden="true" />重播
        </button>
        <button type="button" className="ag-btn" disabled={empty} onClick={() => setFit((v) => v + 1)}><Maximize2 size={14} aria-hidden="true" />适应画布</button>
        <span className="ag-flow-step" aria-live="off">{empty ? '暂无决策路径' : `第 ${Math.min(layout.steps, Math.ceil(shown))} / ${layout.steps} 步`}</span>
      </div>
      {empty ? <p className="ag-empty">完成一次两阶段分析后，这里会推演二元决策路径。</p> : <>
        <svg key={fit} className="ag-flow-svg" viewBox={`${x} ${y} ${w} ${h}`} preserveAspectRatio="xMidYMin meet" role="img"
          aria-label={`二元决策流：${layout.nodes.filter((n) => n.kind === 'step').length} 个节点${terminal ? `，终点 ${maskPrices(terminal.label, zen)}` : ''}`}>
          <defs>
            <marker id="ag-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 8 4 0 8z" className="ag-arrowhead" />
            </marker>
          </defs>
          {layout.band && <g className="ag-band">
            <line x1={x} x2={x + w} y1={layout.band.y} y2={layout.band.y} />
            <text x={x + 10} y={layout.band.y - 6}>{layout.band.label}</text>
          </g>}
          {layout.edges.map((e) => edgeVisible(e.step) && <g key={e.id} className={e.taken ? 'ag-edge is-taken' : 'ag-edge is-alt'}>
            <path id={e.id} d={e.d} markerEnd={e.taken ? 'url(#ag-arrow)' : undefined} />
            {e.taken && !reduced && <circle r="3.2" className="ag-particle"><animateMotion dur="1.6s" repeatCount="indefinite" path={e.d} /></circle>}
          </g>)}
          {layout.nodes.map((n) => nodeVisible(n) && <g key={n.id} className={`ag-node is-${n.kind}${n.kind === 'terminal' ? ` is-${n.answer}` : ''}${picked?.id === n.id ? ' is-picked' : ''}`}
            transform={`translate(${n.x - NODE_W / 2} ${n.y - NODE_H / 2})`}>
            {n.kind === 'terminal' && !reduced && <rect className="ag-pulse" width={NODE_W} height={NODE_H} rx="14" />}
            <rect width={NODE_W} height={NODE_H} rx={n.kind === 'terminal' ? 14 : 9} />
            <text x={10} y={18} className="ag-node-title">{truncate(maskPrices(n.title, zen), 16)}</text>
            <text x={10} y={35} className="ag-node-sub">{nodeSubtitle(n)}</text>
            <foreignObject x="0" y="0" width={NODE_W} height={NODE_H}>
              <button type="button" className="ag-node-hit" tabIndex={n.kind === 'alt' ? -1 : 0}
                aria-label={`${maskPrices(n.title, zen)}${n.answer ? `：${n.answer}` : ''}`} onClick={() => { setPicked(n); if (n.source && onPickNode) onPickNode(n.source); }} />
            </foreignObject>
          </g>)}
        </svg>
        {picked && <div className="ag-flow-detail" role="status" data-testid="agent-flow-detail">
          <b>{maskPrices(picked.title, zen)}</b>
          {picked.source && <>
            <span>{picked.source.question && maskPrices(picked.source.question, zen)}</span>
            <span>判定 <b>{picked.source.answer}</b>{picked.source.bar_range && <> · K 线区间 <b>{picked.source.bar_range}</b></>}</span>
            <p>{maskPrices(picked.source.reason, zen) || '—'}</p>
          </>}
          <button type="button" className="ag-link" onClick={() => setPicked(null)}>收起</button>
        </div>}
      </>}
    </div>
  );
}

function nodeSubtitle(n: FlowNode): string {
  if (n.kind === 'alt') return '未走分支';
  if (n.kind === 'terminal') return '终点裁决';
  return `${n.phase === 'GATE' ? '闸门' : '策略'} · ${n.answer}`;
}

function truncate(text: string, max: number) {
  return [...text].length > max ? `${[...text].slice(0, max - 1).join('')}…` : text;
}
