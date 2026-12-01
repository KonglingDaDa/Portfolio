import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { InfoTip } from '../../components/ui/InfoTip';
import { KeyRound, PlugZap, Save } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { api } from '../../contracts/api';
import type { AIConfig, AIConnectionResult } from '../../contracts/types';
import { errorText } from '../stocks/lib/format';
import { useLoader } from '../stocks/lib/hooks';
import { Notice, Segmented, Skeleton } from '../stocks/ui';

export function AIPrefsPanel() {
  return <><AIConfigCard /><PrefsCard /></>;
}

function AIConfigCard() {
  const loaded = useLoader('ai-config', (signal) => api.getAIConfig(signal));
  const [config, setConfig] = useState<AIConfig | null>(null);
  const [baseURL, setBaseURL] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setAPIKey] = useState('');
  const [busy, setBusy] = useState<'save' | 'clear' | 'test' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const [test, setTest] = useState<AIConnectionResult | null>(null);

  useEffect(() => {
    if (!loaded.data) return;
    setConfig(loaded.data);
    setBaseURL(loaded.data.base_url);
    setModel(loaded.data.model);
  }, [loaded.data]);

  const dirty = config !== null && (baseURL.trim() !== config.base_url || model.trim() !== config.model || apiKey !== '');

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy('save');
    setMessage(null);
    setTest(null);
    try {
      const saved = await api.updateAIConfig({ base_url: baseURL.trim(), model: model.trim(), ...(apiKey ? { api_key: apiKey } : {}) });
      setConfig(saved);
      setAPIKey('');
      setMessage({ tone: 'ok', text: 'AI 接口配置已保存；密钥仅保存在本机，界面只显示掩码。' });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function clearKey() {
    if (!config) return;
    setBusy('clear');
    setMessage(null);
    setTest(null);
    try {
      const saved = await api.updateAIConfig({ base_url: config.base_url, model: config.model, clear_api_key: true });
      setConfig(saved);
      setAPIKey('');
      setMessage({ tone: 'ok', text: '已清除本地保存的 API Key。' });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    setBusy('test');
    setMessage(null);
    setTest(null);
    try {
      const result = await api.testAIConfig();
      setTest(result);
      if (!result.reachable) setMessage({ tone: 'warn', text: '接口未响应，请检查 Base URL 与网络。' });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2 className="st-heading">通用 AI 接口（OpenAI 兼容）<InfoTip content="用于复盘日志的双语翻译与单日诊断；不配置时全部记账与统计功能照常可用。" label="通用 AI 接口（OpenAI 兼容）说明" /></h2></div>
        {config && <span className={`pf-badge${config.configured ? ' pf-badge--accent' : ' pf-badge--warn'}`}>{config.configured ? '已配置' : '未配置'}</span>}
      </div>
      {loaded.error && <Notice tone="error" title="AI 配置加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={loaded.reload}>重试</button>}>{loaded.error}</Notice>}
      {!config && !loaded.error && <Skeleton />}
      {config && <form className="pf-form" onSubmit={save} autoComplete="off">
        <div className="pf-form-grid">
          <label className="pf-field">Base URL
            <input type="url" required value={baseURL} spellCheck={false} placeholder="http://127.0.0.1:3425/v1" onChange={(e) => setBaseURL(e.target.value)} />
            <small>需包含 /v1 等路径前缀</small>
          </label>
          <label className="pf-field">模型名称
            <input value={model} spellCheck={false} placeholder="gpt-4o-mini" onChange={(e) => setModel(e.target.value)} />
          </label>
          <label className="pf-field">API Key
            <input type="password" value={apiKey} autoComplete="new-password" spellCheck={false}
              placeholder={config.has_api_key ? '已保存，留空则保持不变' : '粘贴新的密钥'} onChange={(e) => setAPIKey(e.target.value)} />
            <small>{config.has_api_key ? <>当前密钥 <span className="st-key-preview">{config.api_key_preview ?? '••••'}</span></> : '尚未保存密钥'}</small>
          </label>
        </div>
        {test && test.reachable && <Notice tone="ok" title="连通成功">模型 {test.model || model || '默认'} 可用。</Notice>}
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        <div className="pf-dialog-foot">
          {config.has_api_key && <button type="button" className="pf-btn pf-btn--danger" disabled={busy !== null} onClick={() => void clearKey()}>
            <KeyRound size={14} aria-hidden="true" />{busy === 'clear' ? '清除中…' : '清除密钥'}
          </button>}
          <button type="button" className="pf-btn" disabled={busy !== null || dirty} title={dirty ? '请先保存修改再测试' : undefined} onClick={() => void runTest()}>
            <PlugZap size={14} aria-hidden="true" />{busy === 'test' ? '测试中…' : '测试连通性'}
          </button>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={busy !== null || !dirty}><Save size={14} aria-hidden="true" />{busy === 'save' ? '保存中…' : '保存配置'}</button>
        </div>
      </form>}
    </article>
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
          <div><h3 id="pref-zen">隐私模式</h3><p id="pref-zen-hint">隐藏页面与图表中的全部美元金额（百分比照常显示），适合录屏或公开场合。</p></div>
          <div className="st-row-controls">
            <input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} aria-labelledby="pref-zen" aria-describedby="pref-zen-hint"
              checked={prefs.zen_mode} disabled={disabled} onChange={(e) => void updatePrefs({ zen_mode: e.target.checked })} />
          </div>
        </div>
      </div>
    </article>
  );
}
