import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Compass, Eraser, Loader2, Save } from 'lucide-react';
import { InfoTip } from '../../components/ui/InfoTip';
import { api } from '../../contracts/api';
import type { TradingPlaybook } from '../../contracts/types';
import { errorText } from '../stocks/lib/format';
import { useLoader } from '../stocks/lib/hooks';
import { Modal, Notice, Skeleton } from '../stocks/ui';
import { invalidatePlaybookTags } from '../journal/playbookTags';
import { TagEditor } from './TagEditor';
import {
  CHART_PLATFORM_MAX_BYTES, CORE_LOGIC_MAX_BYTES, NAME_MAX_BYTES, REVIEW_FOCUS_MAX_BYTES,
  emptyPlaybookForm, hasPlaybookContent, sameForm, toForm, toPlaybook, utf8Bytes,
} from './playbookModel';
import type { PlaybookForm } from './playbookModel';

type Message = { tone: 'ok' | 'error'; text: string };

const INFO = '内容为空时不会注入 AI。填写并启用后，自动作为上下文注入日内诊断、单笔与批量起草、日内统计体检和复盘追问；美股长线组合体检不读取这里的内容。';

const CORE_PLACEHOLDER = '1. 市场环境与趋势周期筛选\n2. 标准入场条件与过滤项\n3. 初始止损、分批止盈与仓位规则\n4. 明确放弃交易的情形';
const FOCUS_PLACEHOLDER = '- 区分符合系统但正常止损的计划内成本，与违背规则的侥幸盈利单\n- 重点检查连亏后是否频繁交易或放大仓位';

function statusText(form: PlaybookForm) {
  if (!form.enabled) return '已暂停注入（保留下方内容，暂不传给 AI）';
  return hasPlaybookContent(form) ? '已启用 · 自动注入日内诊断、审阅与追问' : '待填写 · 填入内容保存后自动注入日内 AI';
}

/** 「我的交易系统」: a free-form, empty-by-default trading system injected into intraday AI review. */
export function TradingPlaybookPanel() {
  const loaded = useLoader('trading-playbook', (signal) => api.getTradingPlaybook(signal));
  const [base, setBase] = useState<PlaybookForm | null>(null);
  const [form, setForm] = useState<PlaybookForm | null>(null);
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => { if (loaded.data) { const next = toForm(loaded.data); setBase(next); setForm(next); } }, [loaded.data]);
  const dirty = form !== null && base !== null && !sameForm(form, base);

  const patch = (next: Partial<PlaybookForm>) => { setForm((f) => (f ? { ...f, ...next } : f)); setMessage(null); };

  async function persist(input: TradingPlaybook, kind: 'save' | 'clear', okText: string) {
    setBusy(kind); setMessage(null);
    try {
      const saved = toForm(await api.updateTradingPlaybook(input));
      invalidatePlaybookTags();
      setBase(saved); setForm(saved);
      setMessage({ tone: 'ok', text: okText });
    } catch (e) {
      setMessage({ tone: 'error', text: `${kind === 'save' ? '保存' : '清空'}失败：${errorText(e)}` });
    } finally { setBusy(null); }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form || busy) return;
    let input: TradingPlaybook;
    try { input = toPlaybook(form); } catch (e) { setMessage({ tone: 'error', text: errorText(e) }); return; }
    const okText = !input.enabled ? '已保存：内容保留，暂不注入 AI。'
      : hasPlaybookContent(input) ? '交易系统已保存：之后的日内诊断、单笔审阅与复盘追问都会参考这份内容。' : '已保存：当前内容为空，不会注入 AI。';
    await persist(input, 'save', okText);
  }

  async function clearAll() {
    if (!form || busy) return;
    setConfirmClear(false);
    await persist({ ...emptyPlaybookForm(), enabled: form.enabled }, 'clear', '已清空交易系统内容，AI 不再注入自定义规则。');
  }

  if (!form) {
    return <article className="pf-card">
      {loaded.error ? <Notice tone="error" title="交易系统加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={loaded.reload}>重试</button>}>{loaded.error}</Notice> : <Skeleton />}
    </article>;
  }
  const hasContent = hasPlaybookContent(form);
  const savedHasContent = base !== null && hasPlaybookContent(base);
  const state = !form.enabled ? 'paused' : hasContent ? 'active' : 'empty';

  return (
    <form className="pf-form st-playbook" onSubmit={save} data-testid="playbook-panel">
      <fieldset className="st-playbook-fieldset" disabled={busy !== null}>
      <article className="pf-card">
        <div className="pf-card-head">
          <div><h2 className="st-heading"><Compass size={16} aria-hidden="true" />我的交易系统<InfoTip label="交易系统说明" content={INFO} /></h2>
            <p>用你自己的话写下交易规则，AI 复盘时按这套规则审你的单子。</p></div>
          <label className={`pf-check st-playbook-state is-${state}`} data-testid="playbook-enabled-state">
            <input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} checked={form.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
            {statusText(form)}
          </label>
        </div>
        <div className="st-playbook-meta">
          <TextField label="系统名称" value={form.name} limit={NAME_MAX_BYTES} placeholder="选填，例如：日内顺势系统 / 美股波段策略" testId="playbook-name" onChange={(name) => patch({ name })} />
          <TextField label="看盘图表软件" value={form.chart_platform} limit={CHART_PLATFORM_MAX_BYTES} placeholder="选填，例如：TradingView / Thinkorswim" testId="playbook-chart-platform" onChange={(chart_platform) => patch({ chart_platform })} />
          <TagEditor label="关注交易品种" values={form.primary_symbols} upper testId="playbook-symbol-input" placeholder="选填，例如：AAPL, NVDA, ES, NQ" hint="回车或逗号批量添加，自动转大写。" onChange={(primary_symbols) => patch({ primary_symbols })} />
        </div>
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        <div className="pf-dialog-foot">
          {dirty && <span className="st-dirty">有未保存修改</span>}
          {dirty && <button type="button" className="pf-btn pf-btn--ghost" onClick={() => { setForm(base); setMessage(null); }}>放弃修改</button>}
          {(savedHasContent || hasContent) && <button type="button" className="pf-btn pf-btn--ghost" data-testid="playbook-clear-btn" onClick={() => setConfirmClear(true)}>
            {busy === 'clear' ? <Loader2 size={14} className="ai-spin" aria-hidden="true" /> : <Eraser size={14} aria-hidden="true" />}清空内容
          </button>}
          <button type="submit" className="pf-btn pf-btn--primary" data-testid="playbook-save-btn" disabled={!dirty}>
            {busy === 'save' ? <Loader2 size={14} className="ai-spin" aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}{busy === 'save' ? '保存中…' : '保存交易系统'}
          </button>
        </div>
      </article>
      <article className="pf-card">
        <div className="pf-card-head"><div><h2 className="st-heading">核心交易逻辑与复盘要求</h2>
          <p>不限格式，AI 会把整段文字当作上下文读取。</p></div></div>
        <div className="st-playbook-body">
          <AreaField label="核心交易逻辑" sub="无论是三大核心原则还是五大模块，直接按你的习惯分段或用 Markdown 自由编写，AI 会作为整体上下文读取。"
            value={form.core_logic} limit={CORE_LOGIC_MAX_BYTES} unit="64 KB" rows={12} placeholder={CORE_PLACEHOLDER} testId="playbook-core-logic" onChange={(core_logic) => patch({ core_logic })} />
          <AreaField label="复盘关注点与 AI 点评要求" optional sub="选填：告诉 AI 复盘时重点帮你盯哪些执行环节或采用怎样的点评口径。"
            value={form.review_focus} limit={REVIEW_FOCUS_MAX_BYTES} unit="32 KB" rows={6} placeholder={FOCUS_PLACEHOLDER} testId="playbook-review-focus" onChange={(review_focus) => patch({ review_focus })} />
        </div>
      </article>
      <article className="pf-card">
        <div className="pf-card-head"><div><h2 className="st-heading">自定义标签池</h2><p>保存后可在复盘日志的单笔复盘中一键点选，AI 起草时也优先使用这些标签。</p></div></div>
        <div className="pf-form-grid">
          <TagEditor label="自定义入场 / 形态（Setup）标签" values={form.custom_setup_tags} testId="playbook-setup-tag-input" placeholder="输入自定义入场标签，回车或逗号添加" onChange={(custom_setup_tags) => patch({ custom_setup_tags })} />
          <TagEditor label="自定义错误 / 违纪（Mistake）标签" values={form.custom_mistake_tags} tone="danger" testId="playbook-mistake-tag-input" placeholder="输入自定义错误标签，回车或逗号添加" onChange={(custom_mistake_tags) => patch({ custom_mistake_tags })} />
        </div>
      </article>
      </fieldset>
      <Modal open={confirmClear} title="清空交易系统内容？" onClose={() => setConfirmClear(false)}>
        <p className="pf-muted">名称、看盘软件、关注品种、核心逻辑、复盘关注点和自定义标签都会被清空并立即保存。已打在历史交易上的标签不受影响。</p>
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={() => setConfirmClear(false)}>取消</button>
          <button type="button" className="pf-btn pf-btn--danger" data-testid="playbook-clear-confirm" onClick={() => void clearAll()}>确认清空</button>
        </div>
      </Modal>
    </form>
  );
}

interface FieldProps { label: string; value: string; limit: number; placeholder: string; testId: string; onChange: (v: string) => void }

function TextField({ label, value, limit, placeholder, testId, onChange }: FieldProps) {
  const over = utf8Bytes(value) > limit;
  return (
    <label className="pf-field">{label}
      <input value={value} placeholder={placeholder} spellCheck={false} data-testid={testId} aria-invalid={over || undefined} onChange={(e) => onChange(e.target.value)} />
      {over && <small className="is-over">超过 {limit} 字节上限</small>}
    </label>
  );
}

function AreaField({ label, sub, optional, value, limit, unit, rows, placeholder, testId, onChange }: FieldProps & { sub: string; optional?: boolean; unit: string; rows: number }) {
  const bytes = utf8Bytes(value);
  const over = bytes > limit;
  return (
    <label className="pf-field pf-field--wide st-slot">
      <span className="st-slot-head">{label}{optional && <small className="pf-muted">选填</small>}</span>
      <small className="st-slot-sub">{sub}</small>
      <textarea rows={rows} value={value} placeholder={placeholder} spellCheck={false} data-testid={testId} aria-invalid={over || undefined} onChange={(e) => onChange(e.target.value)} />
      <small className="st-slot-foot">
        <span>支持 Markdown，保存时去掉首尾空白。</span>
        <span className={over ? 'is-over' : undefined}>{value.length.toLocaleString()} 字 · {(bytes / 1024).toFixed(1)} / {unit}{over ? ' · 超出上限' : ''}</span>
      </small>
    </label>
  );
}
