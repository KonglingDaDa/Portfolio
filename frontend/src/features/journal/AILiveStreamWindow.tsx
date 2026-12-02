import { useEffect, useLayoutEffect, useRef } from 'react';
import type { DiagnoseSection } from '../../contracts/types';
import { liveLineText, purgeAndReconnectForZen, useLiveStream } from './liveStream';
import type { LiveKind } from './liveStream';

/*
 * Read-only live ticker of a running day diagnosis: tool calls, reasoning and output tokens flow in at the
 * bottom and push older lines up under a top fade. It is decoration for sighted users only (aria-hidden, no
 * pointer events); progress for assistive tech stays in the existing role="status" bar. The parent mounts it
 * only while the day's run exists, and the store drops the buffer when the run ends.
 */

const SECTION_TAG: Record<DiagnoseSection, string> = { ALL: '全部', OVERVIEW_CONCLUSION: '总览', EXECUTION_DISCIPLINE: '执行', KEY_TRADES: '关键单' };
const KIND_TAG: Record<LiveKind, string> = { TOOL: '工具', THINKING: '思考', CONTENT: '输出', SYSTEM: '' };
const KIND_CLASS: Record<LiveKind, string> = { TOOL: 'is-tool', THINKING: 'is-think', CONTENT: 'is-content', SYSTEM: 'is-system' };

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function AILiveStreamWindow({ streamKey, zen }: { streamKey: string; zen: boolean }) {
  const snapshot = useLiveStream(streamKey);
  const viewport = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const prevZen = useRef(zen);

  useEffect(() => {
    if (!prevZen.current && zen) purgeAndReconnectForZen(streamKey);
    prevZen.current = zen;
  }, [zen, streamKey]);

  // Keeps the newest line anchored at the bottom; eases toward it so the text glides up instead of jumping.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    if (reducedMotion()) { el.scrollTop = el.scrollHeight; return; }
    if (frame.current) return;
    const step = () => {
      const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (gap <= 0.5) { frame.current = 0; return; }
      el.scrollTop += Math.max(1, gap * 0.22);
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  }, [snapshot]);

  useEffect(() => {
    const el = viewport.current;
    if (el) el.scrollTop = el.scrollHeight;
    return () => { if (frame.current) cancelAnimationFrame(frame.current); frame.current = 0; };
  }, []);

  const lines = snapshot?.lines ?? [];
  return <div className="jr-ls" data-testid="ai-live-stream-window" aria-hidden="true">
    <div ref={viewport} className="jr-ls-viewport">
      {lines.map((line, idx) => {
        const hot = line.id === snapshot?.hotId;
        const prevRaw = idx > 0 ? lines[idx - 1]?.text ?? '' : '';
        const nextRaw = idx + 1 < lines.length ? lines[idx + 1]?.text ?? '' : '';
        const text = liveLineText(line, zen, prevRaw, nextRaw);
        if (!text && !hot) return null;
        return <p key={line.id} className={`jr-ls-line ${KIND_CLASS[line.kind]}${line.continued ? ' is-cont' : ''}`}>
          <span className="jr-ls-tag">
            <span className="jr-ls-sec">[{line.section ? SECTION_TAG[line.section] : '系统'}]</span>
            {KIND_TAG[line.kind] && <span className="jr-ls-kind">{KIND_TAG[line.kind]}</span>}
          </span>
          <span className="jr-ls-text">{text}{hot && <span className="jr-ls-caret">▍</span>}</span>
        </p>;
      })}
    </div>
  </div>;
}
