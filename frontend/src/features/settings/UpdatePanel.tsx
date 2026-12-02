import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  CircleAlert, CircleArrowUp, CircleCheck, Check, ChevronDown, Copy, Download, KeyRound, LoaderCircle, Power, RefreshCw,
  RotateCcw, Shield, ShieldCheck, TriangleAlert, Undo2,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { InfoTip } from '../../components/ui/InfoTip';
import { api, APIRequestError } from '../../contracts/api';
import type { UpdateConfig, UpdateConfigInput, UpdateOutcome, UpdateReleaseInfo, UpdateStatus } from '../../contracts/types';
import { dateTime, errorText } from '../stocks/lib/format';
import { Notice, Segmented, Skeleton } from '../stocks/ui';
import {
  beginHandover, clearHandover, HANDOVER_TIMEOUT_MS, isBusyState, publishUpdateStatus, refreshUpdateStatus, useLiveUpdateSnapshot,
} from './updateStore';
import type { Handover } from './updateStore';

export const DEFAULT_REPO_URL = 'https://github.com/KonglingDaDa/Portfolio';
/** `https://github.com/<owner>/<repo>`; the backend re-validates (SSRF allow-list), this only catches typos early. */
const repoURLPattern = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const normalizeRepo = (value: string) => value.trim().replace(/\/+$/, '');
function isRepoURL(value: string) {
  const repo = value.split('/').at(-1);
  return repoURLPattern.test(value) && repo !== '.' && repo !== '..';
}

const intervals = [
  { value: '1', label: '每 1 小时' },
  { value: '3', label: '每 3 小时 · 推荐' },
  { value: '6', label: '每 6 小时' },
  { value: '0', label: '仅手动' },
] as const;
type IntervalValue = typeof intervals[number]['value'];
const intervalText = (hours: number) => hours <= 0 ? '仅手动检查' : `每 ${hours} 小时`;

const platformName: Record<string, string> = { darwin: 'macOS', windows: 'Windows', linux: 'Linux' };
const bytesFormat = new Intl.NumberFormat('en-US');
const relativeFormat = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });
const mb = (bytes: number, digits = 2) => (Math.max(0, bytes) / 1_048_576).toFixed(digits);
const sr = (text: string) => <span className="st-sr-only">{text}</span>;

function relativeTime(ts: string) {
  const seconds = (Date.parse(ts) - Date.now()) / 1000;
  if (!Number.isFinite(seconds)) return '—';
  const abs = Math.abs(seconds);
  if (abs < 45) return '刚刚';
  if (abs < 3_600) return relativeFormat.format(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return relativeFormat.format(Math.round(seconds / 3_600), 'hour');
  return relativeFormat.format(Math.round(seconds / 86_400), 'day');
}

function Stamp({ ts }: { ts: string }) {
  return <time dateTime={ts} title={`${dateTime(ts)}（美东时间）`}>{relativeTime(ts)}</time>;
}

type Tone = 'ok' | 'warn' | 'error' | 'info';
interface Message { tone: Tone; title?: string; text: string }

function MessageNotice({ message }: { message: Message }) {
  return <Notice tone={message.tone} {...(message.title ? { title: message.title } : {})}>{message.text}</Notice>;
}

/** Settings → 软件更新. Every UpdateStatus an action returns is published to the shared store, so the sidebar badge follows instantly. */
export function UpdatePanel() {
  const snap = useLiveUpdateSnapshot();
  const { status, handover } = snap;
  const restartView = handover && (handover.phase === 'waiting' || handover.phase === 'online');

  if (!status) {
    if (snap.unsupported) {
      return <Notice tone="info" title="当前本地引擎未提供软件更新接口">
        正在运行的引擎版本较旧（或为开发测试桩），没有 /settings/update 接口。换用支持签名自更新的版本后，这里会显示版本、巡检策略与更新状态。
      </Notice>;
    }
    if (snap.error) {
      return <Notice tone="error" title="无法读取更新状态" action={<button type="button" className="pf-btn pf-btn--sm" onClick={() => void refreshUpdateStatus()}>重试</button>}>{snap.error}</Notice>;
    }
    return <article className="pf-card"><Skeleton label="正在读取更新状态…" /></article>;
  }

  return (
    <div className="st-up">
      {snap.reloadSuggested && !handover && <Notice tone="info" title={`本地引擎已更新至 ${status.current_version}`}
        action={<button type="button" className="pf-btn pf-btn--sm" onClick={() => window.location.reload()}><RefreshCw size={14} aria-hidden="true" />刷新页面</button>}>
        当前页面仍是旧版界面，刷新即可载入新版。
      </Notice>}
      {status.last_outcome.kind !== 'NONE' && !restartView && <OutcomeBanner outcome={status.last_outcome} current={status.current_version} />}
      {handover && <HandoverCard handover={handover} />}
      {snap.error && !handover && <Notice tone="warn" title="更新状态刷新失败，下面显示的是上次读取的结果"
        action={<button type="button" className="pf-btn pf-btn--sm" onClick={() => void refreshUpdateStatus()}>重试</button>}>{snap.error}</Notice>}
      {!restartView && <StatusCard status={status} locked={handover !== null} />}
      {status.available && <ReleaseCard release={status.available} ready={status.state === 'READY_TO_RESTART'} />}
      <PolicyCard config={status.config} locked={restartView === true} />
    </div>
  );
}

// ---- 1. last outcome --------------------------------------------------------------------------

const outcomeLook = {
  SUCCEEDED: { tone: 'ok', icon: CircleCheck, title: '更新成功' },
  ROLLED_BACK: { tone: 'warn', icon: Undo2, title: '新版本未通过启动检查，已自动回退' },
  FAILED: { tone: 'error', icon: CircleAlert, title: '更新未能完成' },
} as const satisfies Record<Exclude<UpdateOutcome['kind'], 'NONE'>, { tone: Tone; icon: LucideIcon; title: string }>;

function OutcomeBanner({ outcome, current }: { outcome: UpdateOutcome; current: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const from = outcome.from_version || '旧版本';
  const target = outcome.target_version || '新版本';
  const look = outcomeLook[outcome.kind === 'NONE' ? 'FAILED' : outcome.kind];
  const { tone, icon: Icon, title } = look;
  const bodies: Record<typeof tone, ReactNode> = {
    ok: <>已从 <code>{from}</code> 平滑更新至 <code>{target}</code>，更新前已自动生成账本微备份。</>,
    warn: <><code>{target}</code> 未通过启动健康检查，看门狗已自动回退至 <code>{outcome.from_version || current}</code>，并校验恢复更新前账本快照。</>,
    error: <>从 <code>{from}</code> 更新至 <code>{target}</code> 未完成（当前运行 <code>{current}</code>）。系统未确认自动回退，请核对下方原因；更新前已生成本地账本备份。</>,
  };
  const body = bodies[tone];

  async function dismiss() {
    setBusy(true);
    setError(null);
    try {
      publishUpdateStatus(await api.dismissUpdateOutcome());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`st-up-outcome is-${tone}`} role={tone === 'ok' ? 'status' : 'alert'} aria-labelledby="st-up-outcome-title" data-testid="update-outcome">
      <Icon size={20} aria-hidden="true" className="st-up-outcome-icon" />
      <div className="st-up-outcome-body">
        <h2 id="st-up-outcome-title">{title}</h2>
        <p>{body}</p>
        {tone !== 'ok' && outcome.message && <p className="st-up-reason"><b>原因</b>{outcome.message}</p>}
        {outcome.completed_at && <small>{tone === 'ok' ? '完成于' : '发生于'} <Stamp ts={outcome.completed_at} /></small>}
        {error && <p className="st-up-inline-error">关闭失败：{error}</p>}
      </div>
      <button type="button" className="pf-btn pf-btn--sm" disabled={busy} onClick={() => void dismiss()}>{busy ? '处理中…' : '知道了'}</button>
    </section>
  );
}

// ---- 2. current version & live state ----------------------------------------------------------

interface StateView { tone: 'idle' | 'busy' | 'ok' | 'new' | 'ready' | 'error'; icon: LucideIcon; spin?: boolean; title: string; detail: ReactNode }

function stateView(status: UpdateStatus): StateView {
  const next = status.available?.version;
  switch (status.state) {
    case 'CHECKING':
      return { tone: 'busy', icon: LoaderCircle, spin: true, title: '正在连接 GitHub 检查发版清单…', detail: '拉取 latest.json 与 latest.json.sig，并用内置公钥核验 Ed25519 签名。' };
    case 'DOWNLOADING':
      return { tone: 'busy', icon: Download, title: `正在下载 ${next ?? '新版本'}`, detail: '边下载边计算 SHA-256，写入隔离暂存目录，不影响当前运行的引擎。' };
    case 'VERIFYING':
      return { tone: 'busy', icon: LoaderCircle, spin: true, title: '正在核验 Ed25519 签名与运行替身自检…', detail: '核对安装包体积与 SHA-256，再让候选程序执行 --self-check（不绑端口、不碰真实账本）。' };
    case 'UP_TO_DATE':
      return { tone: 'ok', icon: CircleCheck, title: '已是最新版本', detail: `${status.current_version} 是当前发版源上的最新版本。` };
    case 'AVAILABLE':
      return { tone: 'new', icon: CircleArrowUp, title: `发现新版本 ${next ?? ''}`.trim(), detail: '下载并完成验签预检后即可一键重启更新；下载期间可照常录单。' };
    case 'READY_TO_RESTART':
      return { tone: 'ready', icon: ShieldCheck, title: `${next ?? '新版本'} 已就绪，等待重启生效`, detail: <span className="st-up-seal is-ok"><ShieldCheck size={13} aria-hidden="true" />Ed25519 签名已核验 · 替身自检通过</span> };
    case 'APPLYING':
      return { tone: 'busy', icon: LoaderCircle, spin: true, title: '正在应用更新，引擎即将重启…', detail: '更新前已微备份账本；完成后刷新页面即可载入新版。' };
    case 'ERROR':
      return { tone: 'error', icon: TriangleAlert, title: '检查或下载更新失败', detail: status.last_error || '未返回错误详情，可稍后重试。' };
    case 'IDLE':
    default:
      return { tone: 'idle', icon: RefreshCw, title: status.last_checked_at ? '等待下一次巡检' : '尚未检查更新', detail: status.config.check_interval_hours > 0 ? `后台按${intervalText(status.config.check_interval_hours)}自动巡检，也可以立即检查。` : '自动巡检已关闭，需要时点「立即检查更新」。' };
  }
}

function StatusCard({ status, locked }: { status: UpdateStatus; locked: boolean }) {
  const [action, setAction] = useState<'check' | 'download' | 'apply' | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const view = stateView(status);
  const busy = isBusyState(status.state) || action !== null || locked;
  const ready = status.state === 'READY_TO_RESTART';
  const blocked = !status.can_self_update;
  const progressId = useId();
  const platform = platformName[status.platform] ?? status.platform;

  async function check(download: boolean) {
    setAction(download ? 'download' : 'check');
    setMessage(null);
    try {
      publishUpdateStatus(await api.checkUpdate(download ? { download: true } : {}));
    } catch (e) {
      setMessage({ tone: 'error', title: download ? '无法开始下载' : '检查更新失败', text: errorText(e) });
    } finally {
      setAction(null);
    }
  }

  async function apply() {
    setAction('apply');
    setMessage(null);
    try {
      const result = await api.applyUpdate();
      if (!result.applying) {
        setMessage({ tone: 'warn', title: '引擎未开始更新', text: '服务端没有接受本次重启请求，请刷新状态后重试。' });
        void refreshUpdateStatus();
        return;
      }
      void beginHandover(result);
    } catch (e) {
      if (e instanceof APIRequestError && e.status === 409) {
        setMessage({ tone: 'warn', title: '暂时不能重启更新', text: e.message });
      } else {
        setMessage({ tone: 'error', title: '无法开始更新', text: errorText(e) });
      }
      void refreshUpdateStatus();
    } finally {
      setAction(null);
    }
  }

  const Icon = view.icon;
  const downloading = status.state === 'DOWNLOADING';
  const total = status.total_bytes > 0 ? status.total_bytes : (status.available?.size_bytes ?? 0);
  const done = Math.min(status.downloaded_bytes, total || status.downloaded_bytes);
  const percent = total > 0 ? Math.floor((done / total) * 100) : null;

  return (
    <article className="pf-card st-up-main" aria-labelledby="st-up-main-title" data-state={status.state}>
      <div className="pf-card-head">
        <div><h2 id="st-up-main-title" className="st-heading">当前版本与更新状态<InfoTip label="软件更新说明" content="从 GitHub Release 的静态下载通道拉取签名清单（不消耗 API 限额）。每个新版都要先通过 Ed25519 验签、SHA-256 核对与替身自检；重启后 8 秒内健康检查不过，看门狗自动退回旧版。" /></h2></div>
        <span className="pf-badge">GitHub Release · 签名通道</span>
      </div>
      <div className="st-up-hero">
        <div className="st-up-current">
          <small>当前版本</small>
          <code className="st-up-ver" translate="no" data-testid="update-current-version">{status.current_version || '—'}</code>
        </div>
        <dl className="st-up-facts">
          <div><dt>运行平台</dt><dd>{platform} · {status.arch}<small translate="no">{status.platform}/{status.arch}</small></dd></div>
          <div><dt>上次巡检</dt><dd>{status.last_checked_at ? <Stamp ts={status.last_checked_at} /> : '尚未检查'}</dd></div>
          <div><dt>巡检周期</dt><dd>{intervalText(status.config.check_interval_hours)}</dd></div>
        </dl>
      </div>

      <div className={`st-up-state is-${view.tone}`}>
        <span className="st-up-state-icon" aria-hidden="true"><Icon size={18} className={view.spin ? 'st-up-spin' : undefined} /></span>
        <div className="st-up-state-text">
          <div role="status">
            <strong id={`${progressId}-label`}>{view.title}</strong>
            <p>{view.detail}</p>
          </div>
          {downloading && <div className="st-up-progress">
            <progress aria-labelledby={`${progressId}-label`} max={total > 0 ? total : undefined} value={total > 0 ? done : undefined} />
            <span className="st-up-progress-read" translate="no">
              <b>{mb(done, 1)}</b> / {total > 0 ? mb(total, 1) : '—'} MB{percent !== null && <> · {percent}%</>}
            </span>
          </div>}
        </div>
      </div>

      {blocked && status.disabled_reason && <Notice tone="info" title="当前运行方式不支持一键重启更新">{status.disabled_reason}</Notice>}
      {message && <MessageNotice message={message} />}

      <div className="st-up-actions">
        {ready && <button type="button" className="pf-btn pf-btn--primary st-up-go" disabled={busy || blocked}
          title={blocked ? status.disabled_reason : undefined} onClick={() => void apply()}>
          <Power size={15} aria-hidden="true" />{action === 'apply' ? '正在请求重启…' : '立即重启并完成更新'}
        </button>}
        {status.state === 'AVAILABLE' && <button type="button" className="pf-btn pf-btn--primary" disabled={busy} onClick={() => void check(true)}>
          <Download size={15} aria-hidden="true" />{action === 'download' ? '正在开始下载…' : '下载并验签'}
        </button>}
        {status.state === 'ERROR' && <button type="button" className="pf-btn" disabled={busy} onClick={() => void check(Boolean(status.available))}>
          <RotateCcw size={15} aria-hidden="true" />重试
        </button>}
        <button type="button" className="pf-btn" disabled={busy} onClick={() => void check(false)}>
          <RefreshCw size={15} aria-hidden="true" className={status.state === 'CHECKING' || action === 'check' ? 'st-up-spin' : undefined} />
          {status.state === 'CHECKING' || action === 'check' ? '检查中…' : '立即检查更新'}
        </button>
      </div>
    </article>
  );
}

// ---- 3. restart handover ----------------------------------------------------------------------

const handoverSteps = [
  { id: 'old', label: '旧引擎交接退出', hint: '落盘 WAL、释放端口' },
  { id: 'down', label: '替换并启动新引擎', hint: '原子换包，旧版留作 .prev' },
  { id: 'new', label: '新实例健康确认', hint: '看门狗 8 秒内确认上线' },
] as const;

const stepMarks = { done: '（已完成）', active: '（进行中）', pending: '（等待）' } as const;
const stepsReached: Record<Handover['observed'], number> = { old: 0, down: 1, new: 3 };

function stepState(index: number, handover: Handover): keyof typeof stepMarks {
  const reached = stepsReached[handover.observed];
  if (index < reached) return 'done';
  return index === reached ? 'active' : 'pending';
}

function HandoverCard({ handover }: { handover: Handover }) {
  const seconds = Math.floor(handover.elapsedMs / 1000);
  const limit = Math.round(HANDOVER_TIMEOUT_MS / 1000);

  if (handover.phase === 'rolled_back' || handover.phase === 'timeout') {
    const rolled = handover.phase === 'rolled_back';
    return (
      <section className="st-up-outcome is-warn" role="alert" aria-labelledby="st-up-handover-title" data-testid="update-handover">
        {rolled ? <Undo2 size={20} aria-hidden="true" className="st-up-outcome-icon" /> : <TriangleAlert size={20} aria-hidden="true" className="st-up-outcome-icon" />}
        <div className="st-up-outcome-body">
          <h2 id="st-up-handover-title">{rolled ? '新版本未能通过启动健康检查' : `${limit} 秒内未检测到新引擎上线`}</h2>
          <p>{rolled
            ? <>检测到引擎运行版本为 <code>{handover.onlineVersion}</code>（未切换至目标版本），正在确认更新结果与回退详情…</>
            : <>更新可能仍在进行，或已在后台回退。刷新页面即可查看引擎的最新状态。</>}</p>
        </div>
        <div className="st-up-outcome-actions">
          {!rolled && <button type="button" className="pf-btn pf-btn--sm pf-btn--primary" onClick={() => window.location.reload()}><RefreshCw size={14} aria-hidden="true" />刷新页面</button>}
          {!rolled && <button type="button" className="pf-btn pf-btn--sm" onClick={() => void beginHandover({ target_version: handover.targetVersion, old_instance_id: handover.oldInstanceId })}>继续等待</button>}
          <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={clearHandover}>{rolled ? '知道了' : '收起'}</button>
        </div>
      </section>
    );
  }

  const online = handover.phase === 'online';
  return (
    <article className={`pf-card st-up-handover${online ? ' is-online' : ''}`} aria-labelledby="st-up-handover-title" data-testid="update-handover" data-phase={handover.phase}>
      <div className="st-up-handover-head">
        <span className="st-up-state-icon" aria-hidden="true">{online ? <CircleCheck size={20} /> : <LoaderCircle size={20} className="st-up-spin" />}</span>
        <div role="status">
          <h2 id="st-up-handover-title">{online ? `新版本 ${handover.onlineVersion ?? handover.targetVersion} 已上线，正在刷新界面…` : '正在原子替换二进制并等待新引擎上线…'}</h2>
          <p>目标版本 <code>{handover.targetVersion}</code>{online ? '' : ' · 请保持此页面打开，新引擎上线后自动刷新'}</p>
        </div>
      </div>
      <ol className="st-up-steps" aria-label="更新交接进度">
        {handoverSteps.map((step, index) => {
          const state = online ? 'done' : stepState(index, handover);
          return <li key={step.id} className={`st-up-step is-${state}`}>
            <span className="st-up-step-mark" aria-hidden="true">{state === 'done' ? <Check size={13} /> : index + 1}</span>
            <span><b>{step.label}</b><small>{step.hint}</small></span>
            {sr(stepMarks[state])}
          </li>;
        })}
      </ol>
      {!online && <p className="st-up-handover-meta" translate="no">已等待 {seconds} 秒 · 最长 {limit} 秒 · 每 0.4 秒探测 /api/v1/health</p>}
      {online && <p className="st-up-handover-meta">没有自动刷新？<button type="button" className="pf-btn pf-btn--sm" onClick={() => window.location.reload()}><RefreshCw size={13} aria-hidden="true" />立即刷新</button></p>}
    </article>
  );
}

// ---- 4. release notes ------------------------------------------------------------------------

type NoteBlock = { kind: 'p'; text: string } | { kind: 'h'; text: string } | { kind: 'ul' | 'ol'; items: string[]; start: number };

/** Plain-text release notes → paragraphs and lists. Text only ever reaches React as text nodes (no HTML). */
/** Strips light Markdown emphasis; the result is still rendered as a plain text node. */
const plainNote = (text: string) => text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim();

function parseNotes(notes: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  const clean = plainNote;
  for (const raw of notes.replace(/\r\n?/g, '\n').split('\n').slice(0, 400)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const bullet = /^[-*•·]\s+(.+)$/.exec(line);
    const numbered = /^(\d{1,3})[.、)）]\s*(.+)$/.exec(line);
    const last = blocks.at(-1);
    if (heading?.[1]) blocks.push({ kind: 'h', text: clean(heading[1]) });
    else if (bullet?.[1]) {
      if (last?.kind === 'ul') last.items.push(clean(bullet[1]));
      else blocks.push({ kind: 'ul', items: [clean(bullet[1])], start: 1 });
    } else if (numbered?.[2]) {
      if (last?.kind === 'ol') last.items.push(clean(numbered[2]));
      else blocks.push({ kind: 'ol', items: [clean(numbered[2])], start: Number(numbered[1]) || 1 });
    } else blocks.push({ kind: 'p', text: clean(line) });
  }
  return blocks;
}

function ReleaseNotes({ notes }: { notes: string }) {
  const blocks = parseNotes(notes);
  if (blocks.length === 0) return <p className="pf-muted">此版本未附发行说明。</p>;
  return (
    <div className="st-up-notes" data-testid="update-notes">
      {blocks.map((block, i) => {
        if (block.kind === 'h') return <p key={i} className="st-up-notes-h">{block.text}</p>;
        if (block.kind === 'p') return <p key={i}>{block.text}</p>;
        const items = block.items.map((item, j) => <li key={j}>{item}</li>);
        return block.kind === 'ol' ? <ol key={i} start={block.start}>{items}</ol> : <ul key={i}>{items}</ul>;
      })}
    </div>
  );
}

const copyTips = { idle: '', ok: '已复制', fail: '复制失败，可悬停查看完整摘要' } as const;

function CopyHash({ value }: { value: string }) {
  const [state, setState] = useState<keyof typeof copyTips>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    window.clearTimeout(timer.current);
    setState('idle');
    let ok = false;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch { /* permission denied or insecure context: report it below */ }
    requestAnimationFrame(() => setState(ok ? 'ok' : 'fail'));
    timer.current = window.setTimeout(() => setState('idle'), 2400);
  }

  return (
    <span className="st-up-copy">
      <button type="button" className="pf-icon-btn pf-icon-btn--xs" aria-label="复制完整 SHA-256 摘要" title="复制完整 SHA-256 摘要"
        data-copied={state === 'ok' || undefined} onClick={() => void copy()}>
        {state === 'ok' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      </button>
      <span role="status" className={`st-up-copy-tip${state === 'fail' ? ' is-fail' : ''}`}>{copyTips[state]}</span>
    </span>
  );
}

function Seal({ ok, on, off }: { ok: boolean; on: string; off: string }) {
  const Icon = ok ? ShieldCheck : Shield;
  return <span className={`st-up-seal${ok ? ' is-ok' : ''}`}><Icon size={13} aria-hidden="true" />{ok ? on : off}</span>;
}

function ReleaseCard({ release, ready }: { release: UpdateReleaseInfo; ready: boolean }) {
  const hash = release.sha256.trim().toLowerCase();
  return (
    <article className="pf-card st-up-release" aria-labelledby="st-up-release-title" data-testid="update-release">
      <div className="pf-card-head">
        <div>
          <h2 id="st-up-release-title" className="st-heading">新版发行说明 <code className="st-up-tag" translate="no">{release.version}</code></h2>
          <p>{release.published_at ? <>发布于 {dateTime(release.published_at)}（美东）</> : '发布时间未知'}{ready ? ' · 已下载并通过预检' : ''}</p>
        </div>
        <p className="st-up-seals">
          {sr('安全校验：')}
          <Seal ok={release.signature_verified} on="Ed25519 签名已核验" off="签名待核验" />
          <Seal ok={release.self_check_passed} on="替身自检通过" off="待下载后自检" />
        </p>
      </div>
      <dl className="st-up-asset">
        <div><dt>安装包</dt><dd translate="no">{release.asset_name || '—'}</dd></div>
        <div><dt>体积</dt><dd>{mb(release.size_bytes)} MB<small translate="no">{bytesFormat.format(release.size_bytes)} 字节</small></dd></div>
        <div className="st-up-asset-hash"><dt>SHA-256</dt><dd>
          {hash ? <>
            <code className="st-up-hash" title={hash} translate="no"><span aria-hidden="true">{hash.slice(0, 12)}…{hash.slice(-12)}</span>{sr(hash)}</code>
            <CopyHash value={hash} />
          </> : '—'}
        </dd></div>
      </dl>
      <ReleaseNotes notes={release.notes} />
    </article>
  );
}

// ---- 5. check policy & release source ---------------------------------------------------------

function PolicyCard({ config, locked }: { config: UpdateConfig; locked: boolean }) {
  const [pending, setPending] = useState<UpdateConfigInput | null>(null);
  const [message, setMessage] = useState<Message | null>(null);

  async function save(patch: UpdateConfigInput, done: string) {
    setPending(patch);
    setMessage(null);
    try {
      publishUpdateStatus(await api.updateUpdateConfig(patch));
      setMessage({ tone: 'ok', text: done });
    } catch (e) {
      setMessage({ tone: 'error', title: '保存失败，设置未改动', text: errorText(e) });
    } finally {
      setPending(null);
    }
  }

  const interval = String(pending?.check_interval_hours ?? config.check_interval_hours) as IntervalValue;
  const autoDownload = pending?.auto_download ?? config.auto_download;
  const autoApply = pending?.auto_apply_idle ?? config.auto_apply_idle;
  const saving = pending !== null;

  return (
    <article className="pf-card" aria-labelledby="st-up-policy-title">
      <div className="pf-card-head"><div>
        <h2 id="st-up-policy-title" className="st-heading">自动巡检策略</h2>
        <p>改动即时保存，后台定时器按新设置重排。{locked ? '引擎重启期间暂不可修改。' : ''}</p>
      </div></div>
      {/* A disabled fieldset natively locks every control below while the engine restarts. */}
      <fieldset className="st-up-fieldset" disabled={locked}>
      <div className="st-row st-row--stack">
        <div><h3 id="st-up-interval">巡检周期</h3><p id="st-up-interval-hint">按周期从 GitHub Release 静态通道拉取签名清单，带 ETag 缓存，不消耗 GitHub API 每小时 60 次的限额。</p></div>
        <div className="st-row-controls" aria-describedby="st-up-interval-hint">
          <Segmented label="巡检周期" value={interval} options={intervals}
            onChange={(value) => { if (!saving && value !== String(config.check_interval_hours)) void save({ check_interval_hours: Number(value) }, `已保存：${intervalText(Number(value))}${Number(value) > 0 ? '巡检，定时器已按新周期重排' : '，后台不再定时巡检'}。`); }} />
        </div>
      </div>
      <div className="st-row">
        <div><h3 id="st-up-auto-dl">发现新版本后自动在后台下载并完成验签预检</h3><p id="st-up-auto-dl-hint">下载到隔离暂存目录，核对 SHA-256 并执行替身自检；只做准备，不会自动重启。</p></div>
        <div className="st-row-controls">
          <input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} aria-labelledby="st-up-auto-dl" aria-describedby="st-up-auto-dl-hint"
            checked={autoDownload} disabled={saving} onChange={(e) => void save({ auto_download: e.target.checked }, e.target.checked ? '已开启后台自动下载与验签预检。' : '已关闭后台自动下载；发现新版后需手动点「下载并验签」。')} />
        </div>
      </div>
      <div className="st-row">
        <div><h3 id="st-up-auto-apply">空闲且无 AI 诊断任务时自动静默重启更新</h3><p id="st-up-auto-apply-hint">仅在新版已就绪、无进行中诊断且连续 10 分钟无编辑操作时触发；默认关闭，以防打断录单。</p></div>
        <div className="st-row-controls">
          <input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} aria-labelledby="st-up-auto-apply" aria-describedby="st-up-auto-apply-hint"
            checked={autoApply} disabled={saving} onChange={(e) => void save({ auto_apply_idle: e.target.checked }, e.target.checked ? '已开启空闲自动更新。' : '已关闭空闲自动更新；新版就绪后由你手动重启。')} />
        </div>
      </div>
      {message && <MessageNotice message={message} />}
      <SourceSettings config={config} />
      </fieldset>
    </article>
  );
}

function SourceSettings({ config }: { config: UpdateConfig }) {
  const [repo, setRepo] = useState(config.repo_url);
  const [token, setToken] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState<'save' | 'default' | 'clear' | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const repoRef = useRef<HTMLInputElement>(null);
  // Follow the saved repo when a save (or another panel) changes it, without clobbering unsaved typing otherwise.
  const [savedRepo, setSavedRepo] = useState(config.repo_url);
  if (savedRepo !== config.repo_url) {
    setSavedRepo(config.repo_url);
    setRepo(config.repo_url);
  }

  const normalized = normalizeRepo(repo);
  const valid = isRepoURL(normalized);
  const invalidShown = touched && !valid;
  const dirty = normalized !== config.repo_url || token !== '';
  const isDefault = config.repo_url === DEFAULT_REPO_URL;

  async function run(kind: 'save' | 'default' | 'clear', patch: UpdateConfigInput, done: string) {
    setBusy(kind);
    setMessage(null);
    try {
      publishUpdateStatus(await api.updateUpdateConfig(patch));
      if (patch.token) setToken('');
      setMessage({ tone: 'ok', text: done });
    } catch (e) {
      setMessage({ tone: 'error', title: '保存失败，发版源未改动', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!valid) { repoRef.current?.focus(); return; }
    const patch: UpdateConfigInput = {};
    if (normalized !== config.repo_url) patch.repo_url = normalized;
    if (token) patch.token = token;
    void run('save', patch, token ? '发版源与只读 Token 已保存；Token 只存本机，界面仅显示掩码。' : '发版仓库地址已保存。');
  }

  return (
    <details className="st-fold st-up-advanced">
      <summary><KeyRound size={15} aria-hidden="true" /><span className="st-up-advanced-title">高级：发版源与私有仓 Token<em>{isDefault ? '默认官方仓库' : '已自定义发版仓库'}{config.has_token ? ' · 已配置 Token' : ''}</em></span><ChevronDown size={15} aria-hidden="true" className="st-module-chev" /></summary>
      <form className="pf-form st-up-source" onSubmit={submit} autoComplete="off" noValidate>
        <div className="pf-field">
          <label htmlFor="st-up-repo">发版仓库地址</label>
          <small id="st-up-repo-hint">格式 https://github.com/owner/repo；只接受 GitHub HTTPS 仓库。</small>
          <div className="st-token-row">
            <input ref={repoRef} id="st-up-repo" type="url" inputMode="url" value={repo} spellCheck={false} required
              aria-invalid={invalidShown} aria-describedby={invalidShown ? 'st-up-repo-hint st-up-repo-error' : 'st-up-repo-hint'}
              onChange={(e) => setRepo(e.target.value)} onBlur={() => { if (repo !== config.repo_url) setTouched(true); }} />
            <button type="button" className="pf-btn pf-btn--sm" disabled={busy !== null || (isDefault && normalized === DEFAULT_REPO_URL)}
              onClick={() => { setRepo(DEFAULT_REPO_URL); setTouched(false); void run('default', { repo_url: DEFAULT_REPO_URL }, '已恢复默认发版仓库 KonglingDaDa/Portfolio。'); }}>
              <RotateCcw size={13} aria-hidden="true" />{busy === 'default' ? '恢复中…' : '恢复默认仓库'}
            </button>
          </div>
          {invalidShown && <small id="st-up-repo-error" className="st-up-field-error"><CircleAlert size={13} aria-hidden="true" /><span className="st-sr-only">错误：</span>请输入 https://github.com/owner/repo 形式的 GitHub 仓库地址。</small>}
        </div>
        <div className="pf-field">
          <label htmlFor="st-up-token">私有仓只读 Token<em className="st-optional">（可选）</em></label>
          <small id="st-up-token-hint">公开仓库留空即可；仅私有仓库需填 Fine-grained Token（Contents: Read-only）。以 0600 权限单独存于本机，不进账本、不进备份包。</small>
          <div className="st-token-row">
            <input id="st-up-token" type="password" value={token} autoComplete="new-password" spellCheck={false} aria-describedby="st-up-token-hint st-up-token-state"
              placeholder={config.has_token ? '已保存，留空则保持不变' : '公开仓库无需填写'} onChange={(e) => setToken(e.target.value)} />
            {config.has_token && <button type="button" className="pf-btn pf-btn--sm pf-btn--danger" disabled={busy !== null}
              onClick={() => void run('clear', { clear_token: true }, '已清除本机保存的只读 Token。')}>
              <KeyRound size={13} aria-hidden="true" />{busy === 'clear' ? '清除中…' : '清除 Token'}
            </button>}
          </div>
          <small id="st-up-token-state">{config.has_token ? <>当前 Token <span className="st-key-preview" translate="no">{config.token_preview || '••••'}</span></> : '尚未保存 Token'}</small>
        </div>
        {message && <MessageNotice message={message} />}
        <div className="pf-dialog-foot">
          <button type="submit" className="pf-btn pf-btn--primary" disabled={busy !== null || !dirty}>{busy === 'save' ? '保存中…' : '保存发版源'}</button>
        </div>
        <div className="st-up-howto">
          <h3 className="pf-section-title">三步发布新版本</h3>
          <ol className="st-steps">
            <li><strong>生成签名密钥：</strong>运行 <code>go run ./cmd/portfolio-release keygen</code>，把私钥配入仓库 Actions Secret <code>PORTFOLIO_RELEASE_PRIVATE_KEY</code>（公钥随源码内置）。</li>
            <li><strong>推送版本标签：</strong><code>git tag vX.Y.Z && git push origin vX.Y.Z</code>。</li>
            <li><strong>自动发版：</strong>GitHub Actions 跑完测试，构建 Windows / macOS 四个安装包并签发 latest.json；各客户端按巡检周期自动发现。</li>
          </ol>
        </div>
      </form>
    </details>
  );
}
