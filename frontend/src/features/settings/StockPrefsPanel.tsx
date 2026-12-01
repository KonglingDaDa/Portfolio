import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { InfoTip } from '../../components/ui/InfoTip';
import { Archive, ArchiveRestore, CloudDownload, FileUp, Pencil, Plus, Save } from 'lucide-react';
import { api } from '../../contracts/api';
import type { QuoteBackfillItem, QuoteImportResult, StockAccount, StockPrefs, StockQuotePoint } from '../../contracts/types';
import { compare, normalizeDecimal, sign } from '../stocks/lib/decimal';
import { dateTime, errorText } from '../stocks/lib/format';
import { bumpStockRevision, publishStockPrefs, reloadStockAccounts, selectStockAccount, useLoader, useStockAccounts, useStockPrefs, useStockRevision } from '../stocks/lib/hooks';
import { Notice, Skeleton, TableRegion } from '../stocks/ui';

// Settings → 股票组合: accounts, risk thresholds, benchmark, quote coverage / backfill / CSV import,
// and the read-only booking conventions (D4 gross dividends + TAX, D5 commissions in cost).

export function StockPrefsPanel() {
  return (
    <div className="st-stock">
      <AccountsCard />
      <PrefsCard />
      <QuotesCard />
      <article className="pf-card">
        <div className="pf-card-head"><div><h2>记账口径说明</h2><p>与券商对账单一致的统一口径，所有统计都按此重放。</p></div></div>
        <ul className="st-rules">
          <li><b>分红</b>：DIVIDEND 记<strong>毛额</strong>；预扣税单独记一笔 TAX（同一时间 +5 秒即可）。</li>
          <li><b>佣金</b>：交易佣金填在买卖流水的「手续费」里，并入持仓成本 / 卖出回笼；收益桥不再单独扣减（D5）。</li>
          <li><b>其他费用</b>：平台费、数据订阅费记 FEE 流水，在收益桥中单独成柱。</li>
          <li><b>拆股</b>：SPLIT 比例 = 新股数 ÷ 旧股数；批次总成本不变，历史收盘价按拆股事件自动复权展示。</li>
          <li><b>行情优先级</b>：手动价（MANUAL）永不被公开行情、回填或导入覆盖。</li>
        </ul>
      </article>
    </div>
  );
}

function AccountsCard() {
  const accounts = useStockAccounts();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2 className="st-heading">股票账户<InfoTip content="美股账本统一以 USD 计价；归档账户停止录入新流水，历史仍参与查看。" label="股票账户说明" /></h2></div>
        <button type="button" className="pf-btn pf-btn--sm" onClick={() => setEditing('new')} disabled={editing === 'new'}><Plus size={13} aria-hidden="true" />新建账户</button>
      </div>
      {accounts.error && <Notice tone="error">{accounts.error}</Notice>}
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {editing === 'new' && <AccountForm account={null} onDone={(text) => { setEditing(null); if (text) setMessage({ tone: 'ok', text }); }} />}
      {!accounts.loaded ? <Skeleton /> : <ul className="st-accounts">
        {accounts.accounts.map((a) => (
          <li key={a.id} className={a.is_archived ? 'is-archived' : undefined}>
            {editing === a.id ? <AccountForm account={a} onDone={(text) => { setEditing(null); if (text) setMessage({ tone: 'ok', text }); }} /> : <>
              <span className="st-account-name"><strong>{a.name}</strong><small>{a.id} · 创建于 {dateTime(a.created_at)}</small></span>
              {a.is_archived ? <span className="pf-badge">已归档</span> : <span className="pf-badge pf-badge--accent">使用中</span>}
              <span className="st-row-controls">
                <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => setEditing(a.id)}><Pencil size={13} aria-hidden="true" />改名</button>
                <ArchiveToggle account={a} onDone={(text, ok) => setMessage({ tone: ok ? 'ok' : 'error', text })} />
              </span>
            </>}
          </li>
        ))}
        {accounts.accounts.length === 0 && <li className="pf-muted">还没有股票账户。</li>}
      </ul>}
    </article>
  );
}

function AccountForm({ account, onDone }: { account: StockAccount | null; onDone: (text: string | null) => void }) {
  const [name, setName] = useState(account?.name ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const input = { name: name.trim(), currency: 'USD', is_archived: account?.is_archived ?? false };
      const saved = account ? await api.updateStockAccount(account.id, input) : await api.createStockAccount(input);
      reloadStockAccounts();
      if (!account) selectStockAccount(saved.id);
      onDone(account ? `已改名为「${saved.name}」` : `已新建账户「${saved.name}」`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="st-inline-form" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onDone(null); } }}>
      <label className="pf-field">{account ? '新名称' : '账户名称'}
        <input required maxLength={512} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：盈透主账户" autoFocus />
      </label>
      <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => onDone(null)}>取消</button>
      <button type="submit" className="pf-btn pf-btn--sm pf-btn--primary" disabled={saving || name.trim() === ''}>{saving ? '保存中…' : '保存'}</button>
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  );
}

function ArchiveToggle({ account, onDone }: { account: StockAccount; onDone: (text: string, ok: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      await api.updateStockAccount(account.id, { name: account.name, currency: account.currency, is_archived: !account.is_archived });
      reloadStockAccounts();
      bumpStockRevision();
      onDone(account.is_archived ? `已恢复「${account.name}」` : `已归档「${account.name}」`, true);
    } catch (e) {
      onDone(errorText(e), false);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" disabled={busy} onClick={() => void run()}>
      {account.is_archived ? <><ArchiveRestore size={13} aria-hidden="true" />恢复</> : <><Archive size={13} aria-hidden="true" />归档</>}
    </button>
  );
}

interface PrefsDraft {
  concentrationOn: boolean; concentration: string; etfOn: boolean; etf: string;
  stop: string; target: string; cashLow: string; cashHigh: string; benchmark: string; riskFree: string;
}

function toDraft(p: StockPrefs): PrefsDraft {
  return {
    concentrationOn: p.concentration_pct != null, concentration: p.concentration_pct ?? '15', etfOn: p.etf_concentration_pct != null, etf: p.etf_concentration_pct ?? '40',
    stop: p.stop_alert_pct, target: p.target_alert_pct, cashLow: p.cash_band_low_pct, cashHigh: p.cash_band_high_pct, benchmark: p.benchmark, riskFree: p.risk_free_pct,
  };
}

function fromDraft(d: PrefsDraft): StockPrefs {
  const pctOf = (raw: string, label: string) => {
    const v = normalizeDecimal(raw);
    if (!v || sign(v) < 0 || compare(v, '100') > 0) throw new Error(`${label}需在 0–100 之间`);
    return v;
  };
  const out: StockPrefs = {
    concentration_pct: d.concentrationOn ? pctOf(d.concentration, '单票集中度上限') : null,
    etf_concentration_pct: d.etfOn ? pctOf(d.etf, 'ETF 集中度上限') : null,
    stop_alert_pct: pctOf(d.stop, '止损临近阈值'),
    target_alert_pct: pctOf(d.target, '目标临近阈值'),
    cash_band_low_pct: pctOf(d.cashLow, '现金目标带下限'),
    cash_band_high_pct: pctOf(d.cashHigh, '现金目标带上限'),
    benchmark: d.benchmark,
    risk_free_pct: pctOf(d.riskFree, '无风险利率'),
  };
  if (compare(out.cash_band_low_pct, out.cash_band_high_pct) > 0) throw new Error('现金目标带下限不能高于上限');
  return out;
}

function PrefsCard() {
  const state = useStockPrefs();
  const [draft, setDraft] = useState<PrefsDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  useEffect(() => { if (state.data) setDraft(toDraft(state.data)); }, [state.data]);
  const dirty = draft && state.data ? JSON.stringify(draft) !== JSON.stringify(toDraft(state.data)) : false;
  const set = (patch: Partial<PrefsDraft>) => { setDraft((d) => (d ? { ...d, ...patch } : d)); setMessage(null); };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    let input: StockPrefs;
    try { input = fromDraft(draft); } catch (e) { setMessage({ tone: 'error', text: errorText(e) }); return; }
    setSaving(true);
    try {
      const saved = await api.updateStockPrefs(input);
      publishStockPrefs(saved);
      bumpStockRevision();
      setMessage({ tone: 'ok', text: '已保存；总览预警、风险指标与集中度提示按新阈值重算。' });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setSaving(false);
    }
  }

  const field = (label: string, hint: string, value: string, onChange: (v: string) => void, suffix = '%', disabled = false) => (
    <label className="pf-field">{label}
      <span className="st-suffix"><input inputMode="decimal" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} /><em>{suffix}</em></span>
      <small>{hint}</small>
    </label>
  );
  return (
    <article className="pf-card">
      <div className="pf-card-head"><div><h2 className="st-heading">风控阈值 · 基准 · 无风险利率<InfoTip content="驱动总览「风险与信号」、持仓权重刻度与收益页 Sharpe / Sortino。" label="风控阈值 · 基准 · 无风险利率说明" /></h2></div></div>
      {state.error && <Notice tone="error">{state.error}</Notice>}
      {!draft ? <Skeleton /> : <form className="pf-form" onSubmit={save}>
        <div className="st-prefs-grid">
          <div className="st-toggle-field">
            <label className="pf-check"><input type="checkbox" className="st-switch" checked={draft.concentrationOn} onChange={(e) => set({ concentrationOn: e.target.checked })} />单票集中度预警（仅个股）</label>
            {field('单票上限', '个股占净值超过即预警；宽基 ETF 不参与', draft.concentration, (v) => set({ concentration: v }), '%', !draft.concentrationOn)}
          </div>
          <div className="st-toggle-field">
            <label className="pf-check"><input type="checkbox" className="st-switch" checked={draft.etfOn} onChange={(e) => set({ etfOn: e.target.checked })} />ETF 集中度预警</label>
            {field('ETF 上限', '单只 ETF 占净值上限，可关闭', draft.etf, (v) => set({ etf: v }), '%', !draft.etfOn)}
          </div>
          {field('止损临近', '现价距止损 ≤ 该比例时进入信号清单', draft.stop, (v) => set({ stop: v }))}
          {field('目标临近', '现价距目标 ≤ 该比例时提示', draft.target, (v) => set({ target: v }))}
          {field('现金目标带 · 下限', '低于下限标记「偏低」', draft.cashLow, (v) => set({ cashLow: v }))}
          {field('现金目标带 · 上限', '高于上限标记「偏高」', draft.cashHigh, (v) => set({ cashHigh: v }))}
          <label className="pf-field">主基准
            <span className="pf-seg pf-seg--sm" role="group" aria-label="主基准">
              {['SPY', 'QQQ'].map((b) => <button key={b} type="button" aria-pressed={draft.benchmark === b} onClick={() => set({ benchmark: b })}>{b}</button>)}
            </span>
            <small>超额收益、Beta、跟踪误差的对比对象</small>
          </label>
          {field('无风险利率（年化）', '用于 Sharpe / Sortino', draft.riskFree, (v) => set({ riskFree: v }))}
        </div>
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        <div className="pf-editor-foot">
          {dirty && <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" onClick={() => state.data && setDraft(toDraft(state.data))}>撤销</button>}
          <button type="submit" className="pf-btn pf-btn--primary pf-btn--sm" disabled={saving || !dirty}><Save size={13} aria-hidden="true" />{saving ? '保存中…' : '保存偏好'}</button>
        </div>
      </form>}
    </article>
  );
}

interface Coverage { symbol: string; first: string; last: string; count: number; gaps: number; sources: Record<string, number>; strip: (string | null)[] }

function coverageOf(quotes: StockQuotePoint[]): { rows: Coverage[]; calendar: string[] } {
  const calendar = [...new Set(quotes.map((q) => q.quote_date))].sort();
  const bySymbol = new Map<string, Map<string, string>>();
  for (const q of quotes) {
    const row = bySymbol.get(q.symbol) ?? new Map<string, string>();
    row.set(q.quote_date, q.source);
    bySymbol.set(q.symbol, row);
  }
  const rows = [...bySymbol.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([symbol, days]) => {
    const dates = [...days.keys()].sort();
    const first = dates[0] ?? '', last = dates.at(-1) ?? '';
    const span = calendar.filter((d) => d >= first && d <= last);
    const sources: Record<string, number> = {};
    for (const s of days.values()) sources[s] = (sources[s] ?? 0) + 1;
    return { symbol, first, last, count: days.size, gaps: span.filter((d) => !days.has(d)).length, sources, strip: calendar.map((d) => days.get(d) ?? null) };
  });
  return { rows, calendar };
}

function QuotesCard() {
  const rev = useStockRevision();
  const quotes = useLoader(`st-quotes:${rev}`, (signal) => api.listQuotes({}, signal));
  const coverage = useMemo(() => coverageOf(quotes.data ?? []), [quotes.data]);
  const [symbols, setSymbols] = useState<Set<string>>(new Set());
  const [from, setFrom] = useState('2026-01-01');
  const [busy, setBusy] = useState(false);
  const [backfill, setBackfill] = useState<{ items: QuoteBackfillItem[] | null; error: string | null } | null>(null);
  const [csv, setCSV] = useState('');
  const [filename, setFilename] = useState('');
  const [imported, setImported] = useState<{ result: QuoteImportResult | null; error: string | null } | null>(null);
  const all = coverage.rows.map((r) => r.symbol);

  async function runBackfill(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setBackfill(null);
    try {
      const items = await api.backfillQuotes({ symbols: [...(symbols.size ? symbols : new Set(all))], date_from: from });
      setBackfill({ items, error: null });
      bumpStockRevision();
    } catch (e) {
      setBackfill({ items: null, error: errorText(e) });
    } finally {
      setBusy(false);
    }
  }
  async function runImport(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setImported(null);
    try {
      const result = await api.importQuotes({ filename: filename || 'quotes.csv', csv });
      setImported({ result, error: null });
      bumpStockRevision();
    } catch (e) {
      setImported({ result: null, error: errorText(e) });
    } finally {
      setBusy(false);
    }
  }
  const sourceLabel = (s: Record<string, number>) => Object.entries(s).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ');

  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2 className="st-heading">行情数据 · 历史收盘价覆盖度<InfoTip label="行情覆盖条说明" content="全高实心绿条 = 公开 / 导入收盘价；半高斜纹琥珀条 = 手动价；底部空槽 = 缺口。手动价不会被自动行情覆盖。" /></h2><p>{coverage.calendar.length} 个交易日 · {coverage.calendar[0] ?? '—'} → {coverage.calendar.at(-1) ?? '—'}</p></div>
      </div>
      {quotes.error && <Notice tone="error">{quotes.error}</Notice>}
      {!quotes.data && !quotes.error && <Skeleton />}
      {quotes.data && <TableRegion label="各标的历史收盘价覆盖度" className="pf-table-wrap--flat">
        <table className="pf-table pf-table--dense st-coverage">
          <thead><tr><th scope="col">代码</th><th scope="col">首日 → 末日</th><th scope="col" className="num">条数</th><th scope="col" className="num">缺口</th><th scope="col">来源构成</th><th scope="col">覆盖条</th></tr></thead>
          <tbody>{coverage.rows.map((r) => (
            <tr key={r.symbol}>
              <th scope="row">{r.symbol}</th>
              <td>{r.first} → {r.last}</td>
              <td className="num">{r.count}</td>
              <td className={`num${r.gaps ? ' is-warn' : ''}`}>{r.gaps}</td>
              <td className="pf-muted">{sourceLabel(r.sources)}</td>
              <td><span className="st-strip" role="img" aria-label={`${r.symbol} 覆盖 ${r.count}/${coverage.calendar.length} 个交易日，缺口 ${r.gaps}，来源 ${sourceLabel(r.sources)}`}>
                {r.strip.map((s, i) => <i key={i} className={s == null ? 'is-gap' : s === 'MANUAL' ? 'is-manual' : 'is-live'} />)}
              </span></td>
            </tr>
          ))}</tbody>
        </table>
      </TableRegion>}
      <div className="st-quote-tools">
        <form className="st-tool" onSubmit={runBackfill}>
          <h3><CloudDownload size={14} aria-hidden="true" />回填历史收盘价</h3>
          <p className="pf-muted">从 Yahoo / Stooq 拉取日线并按拆股事件还原原始价；不覆盖手动价。单次 ≤32 个代码、≤800 天。</p>
          <label className="pf-field">起始日<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required /></label>
          <div className="pf-symchips" role="group" aria-label="回填代码（不选 = 全部）">
            {all.map((s) => <button key={s} type="button" className="pf-chip" aria-pressed={symbols.has(s)}
              onClick={() => setSymbols((prev) => { const next = new Set(prev); if (next.has(s)) next.delete(s); else next.add(s); return next; })}>{s}</button>)}
          </div>
          <div className="pf-editor-foot">
            <span className="pf-muted pf-kbd-hint">{symbols.size ? `已选 ${symbols.size} 个` : '未选 = 全部代码'}</span>
            <button type="submit" className="pf-btn pf-btn--sm pf-btn--primary" disabled={busy || all.length === 0}>{busy ? '处理中…' : '开始回填'}</button>
          </div>
          {backfill?.error && <Notice tone="error">{backfill.error}</Notice>}
          {backfill?.items && <ul className="st-results">{backfill.items.map((i) => (
            <li key={i.symbol} className={i.error ? 'is-neg' : undefined}><b>{i.symbol}</b>{i.error ? ` 失败：${i.error.message}` : ` 新增 ${i.inserted} · 保留手动 ${i.kept_manual} · ${i.first_date ?? '—'} → ${i.last_date ?? '—'} · 拆股还原 ${i.splits_applied}`}</li>
          ))}</ul>}
        </form>
        <form className="st-tool" onSubmit={runImport}>
          <h3><FileUp size={14} aria-hidden="true" />导入收盘价 CSV</h3>
          <p className="pf-muted">表头 <code>date,symbol,close[,currency]</code>；来源记为 IMPORT，同日手动价保留。上限 4 MiB / 50k 行。</p>
          <label className="pf-drop st-drop"><FileUp size={16} aria-hidden="true" /><span>{filename ? `已选择：${filename}` : '选择 CSV 文件'}</span>
            <input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setFilename(f.name); setCSV(await f.text()); } }} />
          </label>
          <label className="pf-field">或粘贴内容
            <textarea className="pf-code" rows={3} value={csv} onChange={(e) => setCSV(e.target.value)} placeholder={'date,symbol,close\n2026-11-27,NVDA,147.10'} spellCheck={false} />
          </label>
          <div className="pf-editor-foot">
            <button type="submit" className="pf-btn pf-btn--sm pf-btn--primary" disabled={busy || !csv.trim()}>{busy ? '处理中…' : '导入'}</button>
          </div>
          {imported?.error && <Notice tone="error">{imported.error}</Notice>}
          {imported?.result && <Notice tone={imported.result.issues.length ? 'warn' : 'ok'} title="导入完成">
            {imported.result.rows} 行 · 写入 {imported.result.upserted} · 保留手动 {imported.result.kept_manual}
            {imported.result.issues.length > 0 && <>；问题 {imported.result.issues.length} 行：{imported.result.issues.slice(0, 5).map((i) => `第 ${i.row} 行 ${i.message}`).join('；')}</>}
          </Notice>}
        </form>
      </div>
    </article>
  );
}
