import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { InfoTip } from '../../components/ui/InfoTip';
import { Save } from 'lucide-react';
import { api } from '../../contracts/api';
import type { RedLineKey, RedLines } from '../../contracts/types';
import { compare, normalizeDecimal, sign } from '../stocks/lib/decimal';
import { errorText } from '../stocks/lib/format';
import { useLoader } from '../stocks/lib/hooks';
import { Notice, Skeleton } from '../stocks/ui';

type Kind = 'money' | 'pct' | 'count' | 'qty';
const rules: readonly { key: RedLineKey; title: string; hint: string; kind: Kind; unit: string }[] = [
  { key: 'max_daily_loss', title: '当日最深净亏上限', hint: '当日累计净亏达到该金额即停止交易', kind: 'money', unit: '$' },
  { key: 'max_single_loss', title: '单笔最大亏损', hint: '任何一笔交易的净亏不得超过该金额', kind: 'money', unit: '$' },
  { key: 'max_position_qty', title: '最大持仓手数', hint: '同一时刻的最大合约 / 股数', kind: 'qty', unit: '手' },
  { key: 'max_profit_drawback_pct', title: '盈利峰值回撤停手', hint: '当日浮盈从峰值回吐超过该比例即停手', kind: 'pct', unit: '%' },
  { key: 'max_consecutive_losses', title: '最大连亏笔数', hint: '连续亏损达到该笔数即离场冷静', kind: 'count', unit: '笔' },
  { key: 'max_daily_trades', title: '单日最大交易笔数', hint: '防止过度交易；超出当日评级记为 F', kind: 'count', unit: '笔' },
];

export function RedLinesPanel() {
  const loaded = useLoader('red-lines', (signal) => api.getRedLines(signal));
  const [draft, setDraft] = useState<RedLines | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  useEffect(() => { if (loaded.data) setDraft(loaded.data); }, [loaded.data]);
  const dirty = draft !== null && loaded.data !== null && JSON.stringify(draft) !== JSON.stringify(loaded.data);

  function update(key: RedLineKey, patch: Partial<RedLines[RedLineKey]>) {
    setDraft((d) => (d ? { ...d, [key]: { ...d[key], ...patch } } : d));
    setMessage(null);
  }

  function validate(d: RedLines): RedLines {
    const out = { ...d };
    for (const rule of rules) {
      const value = normalizeDecimal(d[rule.key].threshold || '0');
      if (!value || sign(value) < 0) throw new Error(`${rule.title}：阈值必须是非负数`);
      if (d[rule.key].enabled && sign(value) === 0) throw new Error(`${rule.title}：启用时阈值必须大于 0`);
      if (rule.kind === 'pct' && compare(value, '100') > 0) throw new Error(`${rule.title}：比例需在 0–100 之间`);
      if (rule.kind === 'count' && value.includes('.')) throw new Error(`${rule.title}：请填写整数笔数`);
      out[rule.key] = { enabled: d[rule.key].enabled, threshold: value };
    }
    return out;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setMessage(null);
    let input: RedLines;
    try { input = validate(draft); } catch (e) { setMessage({ tone: 'error', text: errorText(e) }); return; }
    setSaving(true);
    try {
      const saved = await api.updateRedLines(input);
      setDraft(saved);
      setMessage({ tone: 'ok', text: '纪律红线已保存，复盘日志的纪律仪表将按新阈值计算。' });
      loaded.reload();
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2 className="st-heading">个人交易纪律红线<InfoTip content="6 条硬红线驱动单日复盘「行为纪律」仪表与建议评级；关闭的红线不参与判定。" label="个人交易纪律红线说明" /></h2></div>
      </div>
      {loaded.error && <Notice tone="error" title="红线配置加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={loaded.reload}>重试</button>}>{loaded.error}</Notice>}
      {!draft && !loaded.error && <Skeleton />}
      {draft && <form onSubmit={save} style={{ display: 'grid', gap: '.6rem' }}>
        <div>
          {rules.map((rule) => {
            const value = draft[rule.key];
            const id = `redline-${rule.key}`;
            return (
              <div key={rule.key} className={`st-redline${value.enabled ? '' : ' is-off'}`}>
                <input id={`${id}-on`} type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)}
                  checked={value.enabled} aria-describedby={`${id}-hint`} onChange={(e) => update(rule.key, { enabled: e.target.checked })} />
                <label htmlFor={`${id}-on`}><h3>{rule.title}</h3><p id={`${id}-hint`}>{rule.hint}</p></label>
                <label className="st-threshold">
                  {rule.unit === '$' && <span aria-hidden="true">$</span>}
                  <input inputMode={rule.kind === 'count' ? 'numeric' : 'decimal'} value={value.threshold} disabled={!value.enabled} aria-label={`${rule.title}阈值（${rule.unit}）`}
                    onChange={(e) => update(rule.key, { threshold: e.target.value })} />
                  {rule.unit !== '$' && <span aria-hidden="true">{rule.unit}</span>}
                </label>
              </div>
            );
          })}
        </div>
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        <div className="pf-dialog-foot">
          {dirty && <button type="button" className="pf-btn pf-btn--ghost" onClick={() => { setDraft(loaded.data); setMessage(null); }}>放弃修改</button>}
          <button type="submit" className="pf-btn pf-btn--primary" disabled={saving || !dirty}><Save size={14} aria-hidden="true" />{saving ? '保存中…' : '保存红线'}</button>
        </div>
      </form>}
    </article>
  );
}
