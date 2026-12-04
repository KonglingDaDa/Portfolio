import type { AgentRunDetail } from '../../contracts/types';
import type { LiveText } from './agentStore';

/*
 * Frame-by-frame demo replay of a stored run: the front end re-streams the saved reasoning and answers,
 * then reveals the decision tree and finally the plan lines. Pure: a frame depends only on the elapsed time.
 * Timeline: stage 1 (thinking, then content) → stage 2 (thinking, then content; skipped when short-circuited)
 * → plan + terminal at 85 % → done at 100 %.
 */
export const DEMO_MS = 15_000;
const PLAN_AT = 0.85;

export interface DemoFrame { live: LiveText; phase: 'stage1' | 'stage2' | 'done'; treeSteps: number; showPlan: boolean; done: boolean }

const clamp = (k: number) => Math.max(0, Math.min(1, k));
const slice = (text: string, k: number) => text.slice(0, Math.round(text.length * clamp(k)));

export function demoSkipsStage2(detail: AgentRunDetail): boolean {
  return detail.gate_short_circuited || Boolean(detail.stage2?.gate_short_circuited) || (!detail.stage2_thinking && !detail.stage2_content);
}

export function demoFrame(detail: AgentRunDetail, elapsedMs: number, treeTotal: number, totalMs = DEMO_MS): DemoFrame {
  const p = clamp(elapsedMs / totalMs);
  const skip = demoSkipsStage2(detail);
  const s1End = skip ? PLAN_AT : 0.45;
  const k1 = clamp(p / s1End);
  const k2 = skip ? 0 : clamp((p - s1End) / (PLAN_AT - s1End));
  const live: LiveText = {
    stage1Thinking: slice(detail.stage1_thinking, k1 * 2), stage1Content: slice(detail.stage1_content, k1 * 2 - 1),
    stage2Thinking: slice(detail.stage2_thinking, k2 * 2), stage2Content: slice(detail.stage2_content, k2 * 2 - 1),
  };
  let phase: DemoFrame['phase'] = 'done';
  if (p < s1End) phase = 'stage1'; else if (p < PLAN_AT) phase = 'stage2';
  return { live, phase, treeSteps: treeTotal * clamp(p / PLAN_AT), showPlan: p >= PLAN_AT, done: p >= 1 };
}
