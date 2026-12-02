import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { InfoTip } from '../../components/ui/InfoTip';
import { ChevronDown, Gauge, Globe2, KeyRound, PlugZap, Plus, Save, Sparkles, Waypoints, X } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { api } from '../../contracts/api';
import type { AIConfig, AIConfigInput, AIConnectionResult, AISearchConfigInput, AISubEndpointConfig, AISubEndpointConfigInput, ReasoningEffort } from '../../contracts/types';
import { errorText } from '../stocks/lib/format';
import { useLoader } from '../stocks/lib/hooks';
import { Notice, Segmented, Skeleton } from '../stocks/ui';

type Tone = 'ok' | 'error' | 'warn';
interface Message { tone: Tone; text: string }
type Target = 'MAIN' | 'JEV' | 'EMBEDDING' | 'SEARCH';

const tokenPresets = [4096, 8192, 16384, 32768] as const;
const DEFAULT_MAX_TOKENS = 8192;
const MIN_TOKENS = 512;
const MAX_TOKENS_LIMIT = 131072;
const DEFAULT_EFFORT: ReasoningEffort = 'low';
const reasoningEfforts = [
  { value: 'low', label: '精炼快速（推荐）', title: '保留思维链，约 10–20 秒出齐三章' },
  { value: 'high', label: '深度长思考', title: '思考更充分，单次诊断可能超过 2 分钟' },
  { value: 'none', label: '关闭思考', title: '不输出思维链，最快但推理深度最浅' },
] as const satisfies readonly { value: ReasoningEffort; label: string; title: string }[];
const searchProviders = [
  { value: 'DEEPSEEK', label: 'DeepSeek 搜索' },
  { value: 'EXA', label: 'Exa' },
  { value: 'TAVILY', label: 'Tavily' },
  { value: 'PERPLEXITY', label: 'Perplexity' },
] as const;
type SearchProvider = typeof searchProviders[number]['value'];
const SEARCH_DEFAULT_URL: Record<SearchProvider, string> = {
  DEEPSEEK: 'https://api.deepseek.com',
  EXA: 'https://api.exa.ai',
  TAVILY: 'https://api.tavily.com',
  PERPLEXITY: 'https://api.perplexity.ai',
};
const knownSearchURLs = new Set(Object.values(SEARCH_DEFAULT_URL));
/** The saved main endpoint is DeepSeek's official API and has a key the search module can reuse. */
const mainHasDeepSeekKey = (config: AIConfig) => config.has_api_key && /(^|\.|\/\/)deepseek\.com(?=[/:]|$)/i.test(config.base_url.trim());

export function AIPrefsPanel() {
  const loaded = useLoader('ai-config', (signal) => api.getAIConfig(signal));
  const [config, setConfig] = useState<AIConfig | null>(null);
  useEffect(() => { if (loaded.data) setConfig(loaded.data); }, [loaded.data]);

  return <>
    {loaded.error && !config && <Notice tone="error" title="AI 配置加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={loaded.reload}>重试</button>}>{loaded.error}</Notice>}
    {!config && !loaded.error && <article className="pf-card"><Skeleton /></article>}
    {config && <>
      <MainModelCard config={config} onSaved={setConfig} />
      <section className="st-ai-modules" aria-labelledby="st-ai-modules-title">
        <header className="st-ai-modules-head">
          <h2 id="st-ai-modules-title" className="st-heading"><Sparkles size={16} aria-hidden="true" />可选高阶加速模块</h2>
          <p>不配亦可正常使用基础复盘诊断。三个模块彼此独立，各自保存、各自测试；未配置时系统自动回退到纯本地规则与中文词法检索。</p>
        </header>
        <SubEndpointCard target="JEV" field="jev" config={config} onSaved={setConfig} icon={<Gauge size={16} aria-hidden="true" />}
          title="TypeSafe Jev 决策加速层" defaults={{ base_url: 'https://api.typesafe.ai', model: 'jev-latest' }}
          intro="百毫秒级判断层：标准词库闭合打标、候选片段相关性重排与防注入筛查、长期记忆入库价值判断。未配置时走纯 Go RRF + 确定性规则。" />
        <SubEndpointCard target="EMBEDDING" field="embedding" config={config} onSaved={setConfig} icon={<Waypoints size={16} aria-hidden="true" />}
          title="语义向量 Embedding 接口" defaults={{ base_url: '', model: '' }}
          intro="OpenAI 兼容 /embeddings 接口。配置后知识库在中文词法检索之上叠加余弦相似度 RRF(k=60) 混合召回；保存后建议到「知识库与长期记忆」重建索引。" />
        <SearchCard config={config} onSaved={setConfig} />
      </section>
    </>}
    <PrefsCard />
  </>;
}

/** Every save sends the saved main endpoint unchanged so a module save never edits it. */
function baseInput(config: AIConfig): AIConfigInput {
  return { base_url: config.base_url, model: config.model };
}

function ConnectionResult({ result, fallbackModel }: { result: AIConnectionResult; fallbackModel: string }) {
  return (
    <Notice tone={result.reachable ? 'ok' : 'warn'} title={result.reachable ? '连通成功' : '接口未正常响应'}>
      <span className="st-test-line">
        <span className="st-test-metric">{result.latency_ms} ms</span>
        {(result.model || fallbackModel) && <span className="st-test-metric">{result.model || fallbackModel}</span>}
        {result.detail && <span className="st-test-detail">{result.detail}</span>}
      </span>
    </Notice>
  );
}

function useTester(target: Target) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AIConnectionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true); setResult(null); setError(null);
    try { setResult(await api.testAITarget({ target })); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  const reset = () => { setResult(null); setError(null); };
  return { busy, result, error, run, reset };
}

function KeyField({ id, value, onChange, hasKey, preview, label = 'API Key' }: {
  id: string; value: string; onChange: (v: string) => void; hasKey: boolean; preview: string | undefined; label?: string;
}) {
  return (
    <label className="pf-field" htmlFor={id}>{label}
      <input id={id} type="password" value={value} autoComplete="new-password" spellCheck={false}
        placeholder={hasKey ? '已保存，留空则保持不变' : '粘贴新的密钥'} onChange={(e) => onChange(e.target.value)} />
      <small>{hasKey ? <>当前密钥 <span className="st-key-preview">{preview ?? '••••'}</span></> : '尚未保存密钥'}</small>
    </label>
  );
}

function MainModelCard({ config, onSaved }: { config: AIConfig; onSaved: (c: AIConfig) => void }) {
  const [baseURL, setBaseURL] = useState(config.base_url);
  const [model, setModel] = useState(config.model);
  const [apiKey, setAPIKey] = useState('');
  const [maxTokens, setMaxTokens] = useState(String(config.max_tokens || DEFAULT_MAX_TOKENS));
  const [effort, setEffort] = useState<ReasoningEffort>(config.reasoning_effort || DEFAULT_EFFORT);
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const tester = useTester('MAIN');

  const tokens = Number(maxTokens);
  const tokensValid = Number.isInteger(tokens) && tokens >= MIN_TOKENS && tokens <= MAX_TOKENS_LIMIT;
  const savedTokens = config.max_tokens || DEFAULT_MAX_TOKENS;
  const savedEffort = config.reasoning_effort || DEFAULT_EFFORT;
  const dirty = baseURL.trim() !== config.base_url || model.trim() !== config.model || apiKey !== '' || (tokensValid && tokens !== savedTokens) || effort !== savedEffort;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!tokensValid) { setMessage({ tone: 'error', text: `最大输出 Token 需为 ${MIN_TOKENS}–${MAX_TOKENS_LIMIT} 的整数。` }); return; }
    setBusy('save'); setMessage(null); tester.reset();
    try {
      const saved = await api.updateAIConfig({ base_url: baseURL.trim(), model: model.trim(), max_tokens: tokens, reasoning_effort: effort, ...(apiKey ? { api_key: apiKey } : {}) });
      onSaved(saved);
      setBaseURL(saved.base_url); setModel(saved.model); setMaxTokens(String(saved.max_tokens || DEFAULT_MAX_TOKENS)); setEffort(saved.reasoning_effort || DEFAULT_EFFORT); setAPIKey('');
      setMessage({ tone: 'ok', text: 'AI 接口配置已保存；密钥仅保存在本机，界面只显示掩码。' });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally { setBusy(null); }
  }

  async function clearKey() {
    setBusy('clear'); setMessage(null); tester.reset();
    try {
      onSaved(await api.updateAIConfig({ ...baseInput(config), clear_api_key: true }));
      setAPIKey('');
      setMessage({ tone: 'ok', text: '已清除本地保存的主模型 API Key。' });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally { setBusy(null); }
  }

  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2 className="st-heading">主推理 / 对话模型（OpenAI 兼容）<InfoTip content="用于复盘日志的双语翻译、分章诊断、CSV 表头映射、原书拆卡与各页 AI 体检；不配置时全部记账与统计功能照常可用。" label="主推理模型说明" /></h2></div>
        <span className={`pf-badge${config.configured ? ' pf-badge--accent' : ' pf-badge--warn'}`}>{config.configured ? '已配置' : '未配置'}</span>
      </div>
      <form className="pf-form" onSubmit={save} autoComplete="off">
        <div className="pf-form-grid st-ai-grid">
          <label className="pf-field">Base URL
            <input type="url" value={baseURL} spellCheck={false} placeholder="http://127.0.0.1:3425/v1" onChange={(e) => setBaseURL(e.target.value)} />
            <small>需包含 /v1 等路径前缀</small>
          </label>
          <label className="pf-field">模型名称
            <input value={model} spellCheck={false} placeholder="deepseek-v4-pro" onChange={(e) => setModel(e.target.value)} />
          </label>
          <KeyField id="ai-main-key" value={apiKey} onChange={setAPIKey} hasKey={config.has_api_key} preview={config.api_key_preview} />
          <div className="pf-field">
            <label htmlFor="ai-max-tokens">最大输出 Token（max_tokens）</label>
            <div className="st-token-row">
              <input id="ai-max-tokens" inputMode="numeric" value={maxTokens} aria-invalid={!tokensValid || undefined} aria-describedby="ai-max-tokens-hint"
                onChange={(e) => setMaxTokens(e.target.value.replace(/[^\d]/g, ''))} />
              <div className="st-pills" role="group" aria-label="常用 Token 额度">
                {tokenPresets.map((n) => <button key={n} type="button" className="st-pill" aria-pressed={tokens === n} onClick={() => setMaxTokens(String(n))}>{n}</button>)}
              </div>
            </div>
            <small id="ai-max-tokens-hint">默认 {DEFAULT_MAX_TOKENS}，范围 {MIN_TOKENS}–{MAX_TOKENS_LIMIT}。DeepSeek 推理模型（deepseek-v4-pro / reasoner）的思考链与正文共用此额度，过小会导致正文为空；常规模型 4096 即可。</small>
          </div>
          <div className="pf-field pf-field--wide">
            <span id="ai-effort-label">思考强度（Reasoning Effort）</span>
            <Segmented label="思考强度" value={effort} onChange={setEffort} options={reasoningEfforts} />
            <small className="st-effort-hint">DeepSeek V4 Pro 默认跑 high 长思考易耗时超 2 分钟；日常复盘推荐「精炼快速（low）」，保留思维链且约 10–20 秒出齐三章。</small>
          </div>
        </div>
        {tester.result && <ConnectionResult result={tester.result} fallbackModel={model} />}
        {tester.error && <Notice tone="error" title="测试失败">{tester.error}</Notice>}
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        <div className="pf-dialog-foot">
          {config.has_api_key && <button type="button" className="pf-btn pf-btn--danger" disabled={busy !== null} onClick={() => void clearKey()}>
            <KeyRound size={14} aria-hidden="true" />{busy === 'clear' ? '清除中…' : '清除密钥'}
          </button>}
          <button type="button" className="pf-btn" disabled={busy !== null || tester.busy || dirty} title={dirty ? '请先保存修改再测试' : undefined} onClick={() => void tester.run()}>
            <PlugZap size={14} aria-hidden="true" />{tester.busy ? '测试中…' : '测试连通性'}
          </button>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={busy !== null || !dirty}><Save size={14} aria-hidden="true" />{busy === 'save' ? '保存中…' : '保存配置'}</button>
        </div>
      </form>
    </article>
  );
}

/** Collapsible module shell: status chip + enable switch in the summary row. */
function ModuleShell({ icon, title, sub, children, open, onToggle, reusedKey = false }: {
  icon: ReactNode; title: string; sub: AISubEndpointConfig; children: ReactNode; open: boolean; onToggle: (open: boolean) => void;
  /** The module runs on the main model's key (DeepSeek search), so it is ready without its own key. */
  reusedKey?: boolean;
}) {
  const ready = sub.configured || reusedKey;
  const state = !sub.enabled ? { cls: '', text: '未启用' } : ready ? { cls: ' pf-badge--accent', text: '已启用' } : { cls: ' pf-badge--warn', text: '已启用 · 待补全' };
  return (
    <details className="pf-card st-module" open={open} onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary>
        <span className="st-module-title">{icon}{title}</span>
        <span className={`pf-badge${state.cls}`}>{state.text}</span>
        {sub.has_api_key
          ? <span className="st-key-preview">{sub.api_key_preview ?? '••••'}</span>
          : reusedKey && <span className="st-key-reuse-chip"><KeyRound size={12} aria-hidden="true" />复用主模型密钥</span>}
        <ChevronDown size={16} aria-hidden="true" className="st-module-chev" />
      </summary>
      <div className="st-module-body">{children}</div>
    </details>
  );
}

function SubEndpointCard({ target, field, config, onSaved, icon, title, intro, defaults }: {
  target: Target; field: 'jev' | 'embedding'; config: AIConfig; onSaved: (c: AIConfig) => void;
  icon: ReactNode; title: string; intro: string; defaults: { base_url: string; model: string };
}) {
  const sub = config[field];
  const [open, setOpen] = useState(sub.enabled);
  const [enabled, setEnabled] = useState(sub.enabled);
  const [baseURL, setBaseURL] = useState(sub.base_url || defaults.base_url);
  const [model, setModel] = useState(sub.model || defaults.model);
  const [apiKey, setAPIKey] = useState('');
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const tester = useTester(target);
  const dirty = enabled !== sub.enabled || baseURL.trim() !== sub.base_url || model.trim() !== sub.model || apiKey !== '';

  async function persist(patch: AISubEndpointConfigInput, done: string) {
    setMessage(null); tester.reset();
    try {
      const saved = await api.updateAIConfig({ ...baseInput(config), [field]: patch });
      onSaved(saved);
      const next = saved[field];
      setEnabled(next.enabled); setBaseURL(next.base_url || defaults.base_url); setModel(next.model || defaults.model); setAPIKey('');
      setMessage({ tone: 'ok', text: done });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally { setBusy(null); }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    setBusy('save');
    void persist({ enabled, base_url: baseURL.trim(), model: model.trim(), ...(apiKey ? { api_key: apiKey } : {}) }, `${title}已保存。`);
  }

  return (
    <ModuleShell icon={icon} title={title} sub={sub} open={open} onToggle={setOpen}>
      <p className="st-module-intro">{intro}</p>
      <form className="pf-form" onSubmit={save} autoComplete="off">
        <label className="pf-check">
          <input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          {enabled ? '启用此模块' : '停用（保留已保存的地址与密钥）'}
        </label>
        <div className="pf-form-grid st-ai-grid">
          <label className="pf-field">Base URL
            <input type="url" value={baseURL} spellCheck={false} placeholder={defaults.base_url || 'https://api.example.com/v1'} onChange={(e) => setBaseURL(e.target.value)} />
          </label>
          <label className="pf-field">模型名称
            <input value={model} spellCheck={false} placeholder={defaults.model || 'text-embedding-3-small'} onChange={(e) => setModel(e.target.value)} />
          </label>
          <KeyField id={`ai-${field}-key`} value={apiKey} onChange={setAPIKey} hasKey={sub.has_api_key} preview={sub.api_key_preview} />
        </div>
        {tester.result && <ConnectionResult result={tester.result} fallbackModel={model} />}
        {tester.error && <Notice tone="error" title="测试失败">{tester.error}</Notice>}
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        <div className="pf-dialog-foot">
          {sub.has_api_key && <button type="button" className="pf-btn pf-btn--danger" disabled={busy !== null}
            onClick={() => { setBusy('clear'); void persist({ clear_api_key: true }, '已清除该模块的 API Key。'); }}>
            <KeyRound size={14} aria-hidden="true" />{busy === 'clear' ? '清除中…' : '清除密钥'}
          </button>}
          <button type="button" className="pf-btn" disabled={busy !== null || tester.busy || dirty || !sub.enabled}
            title={dirty ? '请先保存修改再测试' : !sub.enabled ? '启用并保存后可测试' : undefined} onClick={() => void tester.run()}>
            <PlugZap size={14} aria-hidden="true" />{tester.busy ? '测试中…' : '测试连通性'}
          </button>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={busy !== null || !dirty}><Save size={14} aria-hidden="true" />{busy === 'save' ? '保存中…' : '保存模块'}</button>
        </div>
      </form>
    </ModuleShell>
  );
}

/** Accepts `example.com`, `https://www.sec.gov/path` → `sec.gov` style hostnames only. */
function normalizeDomain(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^\*\./, '');
  return /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value) ? value : null;
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

function SearchCard({ config, onSaved }: { config: AIConfig; onSaved: (c: AIConfig) => void }) {
  const sub = config.search;
  const [open, setOpen] = useState(sub.enabled);
  const [enabled, setEnabled] = useState(sub.enabled);
  const [provider, setProvider] = useState(sub.provider || 'EXA');
  const [baseURL, setBaseURL] = useState(sub.base_url);
  const [apiKey, setAPIKey] = useState('');
  const [domains, setDomains] = useState<string[]>(sub.allow_domains);
  const [domainDraft, setDomainDraft] = useState('');
  const [domainError, setDomainError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const tester = useTester('SEARCH');
  const dirty = enabled !== sub.enabled || provider !== (sub.provider || 'EXA') || baseURL.trim() !== sub.base_url || apiKey !== '' || !sameList(domains, sub.allow_domains);
  // DeepSeek search falls back to the main model's DeepSeek key when no dedicated key is saved.
  const canReuseMainKey = !sub.has_api_key && (sub.reuses_main_key || mainHasDeepSeekKey(config));
  const savedReuses = sub.provider === 'DEEPSEEK' && canReuseMainKey;
  const showReuseHint = provider === 'DEEPSEEK' && canReuseMainKey && apiKey === '';

  /** Switching provider moves an empty or official default Base URL to the new provider's official address. */
  function changeProvider(next: string) {
    setProvider(next);
    const current = baseURL.trim().replace(/\/+$/, '');
    const target = SEARCH_DEFAULT_URL[next as SearchProvider];
    if (target && (current === '' || knownSearchURLs.has(current))) setBaseURL(target);
  }

  function addDomain() {
    const parts = domainDraft.split(/[\s,，;；]+/).filter(Boolean);
    if (parts.length === 0) return;
    const bad = parts.filter((p) => !normalizeDomain(p));
    const good = parts.map(normalizeDomain).filter((d): d is string => d !== null);
    setDomains((list) => [...new Set([...list, ...good])]);
    setDomainError(bad.length ? `已忽略无效域名：${bad.join('、')}` : null);
    setDomainDraft('');
  }

  async function persist(patch: AISearchConfigInput, done: string) {
    setMessage(null); tester.reset();
    try {
      const saved = await api.updateAIConfig({ ...baseInput(config), search: patch });
      onSaved(saved);
      const next = saved.search;
      setEnabled(next.enabled); setProvider(next.provider || 'EXA'); setBaseURL(next.base_url); setDomains(next.allow_domains); setAPIKey('');
      setMessage({ tone: 'ok', text: done });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally { setBusy(null); }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (enabled && domains.length === 0) { setMessage({ tone: 'warn', text: '启用联网搜索前请至少添加一个白名单域名。' }); return; }
    setBusy('save');
    void persist({ enabled, provider, base_url: baseURL.trim(), allow_domains: domains, ...(apiKey ? { api_key: apiKey } : {}) }, '受控联网搜索配置已保存。');
  }

  return (
    <ModuleShell icon={<Globe2 size={16} aria-hidden="true" />} title="受控白名单联网搜索" sub={sub} open={open} onToggle={setOpen} reusedKey={savedReuses}>
      <p className="st-module-intro">只在白名单域名内检索公开资料（宏观数据、公司公告、原书勘误等），经防 SSRF 独立客户端抓取并按美东收盘时间锁定历史上限；搜索结果从不携带账本金额。</p>
      <form className="pf-form" onSubmit={save} autoComplete="off">
        <label className="pf-check">
          <input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          {enabled ? '启用此模块' : '停用（保留已保存的配置与密钥）'}
        </label>
        <div className="pf-form-grid st-ai-grid">
          <div className="pf-field"><span>搜索服务商</span>
            <Segmented label="搜索服务商" value={provider} onChange={changeProvider} options={searchProviders} />
          </div>
          <label className="pf-field"><span>Base URL <em className="st-optional">可选</em></span>
            <input type="url" value={baseURL} spellCheck={false} placeholder="留空使用服务商官方地址" onChange={(e) => setBaseURL(e.target.value)} />
          </label>
          <KeyField id="ai-search-key" value={apiKey} onChange={setAPIKey} hasKey={sub.has_api_key} preview={sub.api_key_preview} />
          {showReuseHint && <p className="st-key-reuse pf-field--wide" role="status">
            <KeyRound size={14} aria-hidden="true" />自动复用上方主模型的 DeepSeek API Key（官方 /v1/tools/search 接口，亦可单独填密钥覆盖）
          </p>}
          <div className="pf-field pf-field--wide">
            <label htmlFor="ai-search-domain">白名单域名（allow_domains）</label>
            <div className="st-domain-list" role="list" aria-label="已添加的白名单域名">
              {domains.length === 0 && <span className="pf-muted">尚未添加域名</span>}
              {domains.map((d) => <span key={d} role="listitem" className="st-domain">{d}
                <button type="button" aria-label={`移除 ${d}`} onClick={() => setDomains((list) => list.filter((x) => x !== d))}><X size={12} aria-hidden="true" /></button>
              </span>)}
            </div>
            <div className="st-token-row">
              <input id="ai-search-domain" value={domainDraft} spellCheck={false} placeholder="sec.gov, federalreserve.gov, bls.gov"
                onChange={(e) => setDomainDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addDomain(); } }} />
              <button type="button" className="pf-btn pf-btn--sm" disabled={!domainDraft.trim()} onClick={addDomain}><Plus size={13} aria-hidden="true" />添加</button>
            </div>
            <small>{domainError ?? '回车或逗号分隔批量添加；子域名自动包含在内。'}</small>
          </div>
        </div>
        {tester.result && <ConnectionResult result={tester.result} fallbackModel={provider} />}
        {tester.error && <Notice tone="error" title="测试失败">{tester.error}</Notice>}
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        <div className="pf-dialog-foot">
          {sub.has_api_key && <button type="button" className="pf-btn pf-btn--danger" disabled={busy !== null}
            onClick={() => { setBusy('clear'); void persist({ clear_api_key: true }, '已清除搜索服务的 API Key。'); }}>
            <KeyRound size={14} aria-hidden="true" />{busy === 'clear' ? '清除中…' : '清除密钥'}
          </button>}
          <button type="button" className="pf-btn" disabled={busy !== null || tester.busy || dirty || !sub.enabled}
            title={dirty ? '请先保存修改再测试' : !sub.enabled ? '启用并保存后可测试' : savedReuses ? '将使用主模型的 DeepSeek API Key 测试' : undefined} onClick={() => void tester.run()}>
            <PlugZap size={14} aria-hidden="true" />{tester.busy ? '测试中…' : '测试连通性'}
          </button>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={busy !== null || !dirty}><Save size={14} aria-hidden="true" />{busy === 'save' ? '保存中…' : '保存模块'}</button>
        </div>
      </form>
    </ModuleShell>
  );
}

function PrefsCard() {
  const { prefs, prefsReady, savingPrefs, updatePrefs } = useAppShell();
  const disabled = !prefsReady || savingPrefs;
  return (
    <article className="pf-card">
      <div className="pf-card-head"><div><h2 className="st-heading">界面显示偏好<InfoTip content="保存在本地账本，修改即时生效。" label="界面显示偏好说明" /></h2></div>{savingPrefs && <span className="pf-muted" role="status">保存中…</span>}</div>
      <div>
        <div className="st-row">
          <div><h3 id="pref-stocks">显示股票投资板块</h3><p id="pref-stocks-hint">只改变侧边栏入口，不会删除股票账本。</p></div>
          <div className="st-row-controls">
            <input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} aria-labelledby="pref-stocks" aria-describedby="pref-stocks-hint"
              checked={prefs.show_stocks_section} disabled={disabled} onChange={(e) => void updatePrefs({ show_stocks_section: e.target.checked })} />
          </div>
        </div>
        <div className="st-row">
          <div><h3>默认计价单位</h3><p>日内交易统计按 R 倍数或美元展示。</p></div>
          <div className="st-row-controls">
            <Segmented label="默认计价单位" value={prefs.unit} onChange={(unit) => { if (!disabled && unit !== prefs.unit) void updatePrefs({ unit }); }}
              options={[{ value: 'R', label: 'R 倍数' }, { value: '$', label: '美元 $' }]} />
          </div>
        </div>
        <div className="st-row">
          <div><h3>默认主题</h3><p>浅色为冷调石板紫（Mineral Dusk-Iris）、深色为碳黑终端风。</p></div>
          <div className="st-row-controls">
            <Segmented label="默认主题" value={prefs.theme} onChange={(theme) => { if (!disabled && theme !== prefs.theme) void updatePrefs({ theme }); }}
              options={[{ value: 'dark', label: '深色' }, { value: 'light', label: '浅色' }]} />
          </div>
        </div>
        <div className="st-row">
          <div><h3 id="pref-zen">隐私模式</h3><p id="pref-zen-hint">隐藏页面与图表中的全部美元金额（百分比照常显示），适合录屏或公开场合；开启后 AI 外发请求也只含比率与 R 倍数。</p></div>
          <div className="st-row-controls">
            <input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} aria-labelledby="pref-zen" aria-describedby="pref-zen-hint"
              checked={prefs.zen_mode} disabled={disabled} onChange={(e) => void updatePrefs({ zen_mode: e.target.checked })} />
          </div>
        </div>
      </div>
    </article>
  );
}
