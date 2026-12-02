import { useEffect, useId, useRef } from 'react';
import { AlertTriangle, ArrowLeft, Sparkles } from 'lucide-react';
import type { PriorDependency } from './diagnosisStore';
import { CloseButton, Modal } from './ui';

interface Props {
  /** Current day about to be diagnosed. */
  date: string;
  /** Null keeps the dialog closed; otherwise the blocking prior days, newest first. */
  dependencies: readonly PriorDependency[] | null;
  onParallel: () => void;
  onJump: (day: string) => void;
  onClose: () => void;
}

function stateText(dependency: PriorDependency) {
  const parts = [dependency.running && 'AI 诊断进行中', dependency.unsaved && '有未确认保存的 AI 草稿/修改'].filter(Boolean);
  return parts.join('，');
}

/**
 * A day's diagnosis reads the lessons and long-term memory already saved for earlier days. When an earlier
 * day is still being diagnosed or holds unsaved work, ask before starting in parallel.
 */
export function PriorDayDependencyDialog({ date, dependencies, onParallel, onJump, onClose }: Props) {
  const titleId = useId();
  const latest = dependencies?.[0]?.day ?? null;
  return <Modal open={dependencies !== null && dependencies.length > 0} onClose={onClose} labelledBy={titleId} className="jr-modal-sm jr-prior-dialog"
    testId="prior-day-dependency-dialog">
    {dependencies && latest && <Body titleId={titleId} date={date} dependencies={dependencies} latest={latest} onParallel={onParallel} onJump={onJump} onClose={onClose} />}
  </Modal>;
}

function Body({ titleId, date, dependencies, latest, onParallel, onJump, onClose }: {
  titleId: string; date: string; dependencies: readonly PriorDependency[]; latest: string; onParallel: () => void; onJump: (day: string) => void; onClose: () => void;
}) {
  const primary = useRef<HTMLButtonElement>(null);
  // The <dialog> opens in the parent's effect, after this one; focus the primary action once it is modal.
  useEffect(() => {
    const frame = requestAnimationFrame(() => primary.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  return <div className="jr-modal-body">
    <header className="jr-modal-head">
      <h1 id={titleId} className="jr-prior-title"><AlertTriangle size={18} aria-hidden="true" />检测到前置交易日尚未完成复盘入库</h1>
      <CloseButton onClick={onClose} />
    </header>
    <ul className="jr-prior-list" aria-label="涉及的前置交易日">
      {dependencies.map((dependency) => <li key={dependency.day} data-running={dependency.running || undefined}>
        <b>{dependency.day}</b><span>（{stateText(dependency)}）</span>
      </li>)}
    </ul>
    <p className="jr-prior-text">
      本日（{date}）的 AI 诊断会参考前置日期已保存入库的「经验教训」与长期记忆。若现在直接并行启动，两天的诊断将互不干扰同时运行，但本日将暂不包含前置日期尚未保存入库的新教训。
    </p>
    <footer className="jr-modal-foot">
      <button type="button" className="jr-btn jr-btn-ghost" onClick={onClose}>取消</button>
      <button type="button" className="jr-btn" data-testid="jump-to-prior-day" onClick={() => onJump(latest)}>
        <ArrowLeft size={15} aria-hidden="true" />先去处理 {latest}
      </button>
      <button ref={primary} type="button" className="jr-btn jr-btn-ai" data-testid="confirm-parallel-diagnose" onClick={onParallel}>
        <Sparkles size={15} aria-hidden="true" />立即并行诊断
      </button>
    </footer>
  </div>;
}
