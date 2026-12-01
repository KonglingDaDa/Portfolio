import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Download, FileUp, Undo2 } from 'lucide-react';
import { api } from '../../contracts/api';
import type { CSVSourceFormat, ImportBatch, StockAccount, StockCSVImportCommit, StockCSVImportInput, StockCSVImportPreview } from '../../contracts/types';
import { activityLabels } from './useActivityDraft';
import { dateTime, errorText, quantity, signedMoney, price2 } from './lib/format';
import { bumpStockRevision } from './lib/hooks';
import { Notice, TableRegion, saveBlob } from './ui';

// Inline 4-step CSV import (no dialog): ① upload / paste → ② mapping + time zone →
// ③ preview with problem rows highlighted in the source → ④ commit result.

const formats: CSVSourceFormat[] = ['CUSTOM', 'IBKR', 'TRADINGVIEW', 'TRADOVATE', 'NINJATRADER'];
const mappable = ['activity_type', 'symbol', 'occurred_at', 'qty', 'price', 'fee', 'net_amount', 'split_ratio', 'notes_md'] as const;
/** D4: dividends are booked gross; the withholding is a separate TAX row. */
const template = `activity_type,symbol,occurred_at,qty,price,fee,net_amount,split_ratio,notes_md
DEPOSIT,,2026-01-02 09:30:00,,,,10000,,入金
BUY,AAPL,2026-01-05 10:15:00,10,200,1,-2001,,
SPLIT,AAPL,2026-02-01,,,,0,2,1 拆 2
DIVIDEND,AAPL,2026-02-15 12:00:00,,,,20,,分红毛额
TAX,AAPL,2026-02-15 12:00:05,,,,-2,,预扣税 10%
`;

type Step = 1 | 2 | 3 | 4;
const stepLabels = ['上传 / 粘贴', '映射与时区', '预览校验', '入账结果'];

export function ImportWizard({ accounts, defaultAccount, zen, onClose }: {
  accounts: StockAccount[]; defaultAccount: string; zen: boolean; onClose: () => void;
}) {
  const [step, setStep] = useState<Step>(1);
  const [accountId, setAccountId] = useState(defaultAccount);
  const [format, setFormat] = useState<CSVSourceFormat>('CUSTOM');
  const [zone, setZone] = useState('America/New_York');
  const [filename, setFilename] = useState('');
  const [csv, setCSV] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<StockCSVImportPreview | null>(null);
  const [result, setResult] = useState<StockCSVImportCommit | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const header = useMemo(() => (csv.split(/\r?\n/, 1)[0] ?? '').split(',').map((h) => h.trim().replace(/^"|"$/g, '')).filter(Boolean), [csv]);
  const writable = accounts.filter((a) => !a.is_archived);

  function input(): StockCSVImportInput {
    const columns = Object.fromEntries(Object.entries(mapping).filter(([, v]) => v.trim() !== '').map(([k, v]) => [k, v.trim()]));
    return {
      account_id: accountId, filename: filename || 'pasted.csv', csv, source_format: format, date_time_zone: zone,
      ...(Object.keys(columns).length ? { column_mapping: columns } : {}),
    };
  }
  async function loadFile(file: File | undefined) {
    if (!file) return;
    setFilename(file.name);
    setCSV(await file.text());
  }
  async function runPreview(event?: FormEvent) {
    event?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setPreview(await api.previewStockImport(input()));
      setStep(3);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function commit() {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.commitStockImport(input()));
      setStep(4);
      bumpStockRevision();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function restart() {
    setStep(1); setCSV(''); setFilename(''); setPreview(null); setResult(null); setError(null);
  }

  return (
    <section className="pf-inline-panel" aria-label="CSV 导入向导" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <ol className="pf-steps" aria-label="导入步骤">
        {stepLabels.map((label, i) => <li key={label} aria-current={step === i + 1 ? 'step' : undefined} className={step > i + 1 ? 'is-done' : undefined}>{i + 1} {label}</li>)}
      </ol>
      {step === 1 && <form className="pf-form" onSubmit={(e) => { e.preventDefault(); setStep(2); }}>
        <div className="pf-import-grid">
          <label className="pf-drop">
            <FileUp size={20} aria-hidden="true" />
            <span>{filename ? `已选择：${filename}` : '选择券商导出的 CSV，或在右侧粘贴'}</span>
            <input type="file" accept=".csv,text/csv" onChange={(e) => void loadFile(e.target.files?.[0])} />
          </label>
          <label className="pf-field">CSV 内容
            <textarea value={csv} onChange={(e) => setCSV(e.target.value)} rows={6} spellCheck={false} className="pf-code" placeholder={template} />
            <small>必需列：activity_type、occurred_at、net_amount（入金为正、买入为负）。支持 BOT/SLD/DIV 等常见别名；分红记毛额，预扣税另起一行 TAX。</small>
          </label>
        </div>
        <div className="pf-editor-foot">
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" onClick={() => saveBlob(new Blob([`\ufeff${template}`], { type: 'text/csv' }), 'stock-activities-template.csv')}>
            <Download size={13} aria-hidden="true" />下载模板
          </button>
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" onClick={onClose}>收起</button>
          <button type="submit" className="pf-btn pf-btn--primary pf-btn--sm" disabled={!csv.trim()}>下一步：映射</button>
        </div>
      </form>}
      {step === 2 && <form className="pf-form" onSubmit={(e) => void runPreview(e)}>
        <div className="pf-form-grid">
          <label className="pf-field">导入到账户
            <select required value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {writable.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label className="pf-field">来源格式
            <select value={format} onChange={(e) => setFormat(e.target.value as CSVSourceFormat)}>
              {formats.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </label>
          <label className="pf-field">无时区时间按
            <select value={zone} onChange={(e) => setZone(e.target.value)}>
              <option value="America/New_York">美东 America/New_York</option>
              <option value="UTC">UTC</option>
              <option value="Asia/Shanghai">北京时间 Asia/Shanghai</option>
            </select>
          </label>
        </div>
        <fieldset className="pf-mapping">
          <legend>列映射 <small className="pf-muted">留空 = 按同名列自动识别 · 检测到 {header.length} 列</small></legend>
          {mappable.map((key) => <label key={key} className="pf-field">{key}
            <select value={mapping[key] ?? ''} onChange={(e) => setMapping((m) => ({ ...m, [key]: e.target.value }))}>
              <option value="">自动（{header.includes(key) ? key : '未找到'}）</option>
              {header.map((h) => <option key={h} value={h}>{h}</option>)}
            </select>
          </label>)}
        </fieldset>
        {error && <Notice tone="error" title="预览失败">{error}</Notice>}
        <div className="pf-editor-foot">
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" onClick={() => setStep(1)}>上一步</button>
          <button type="submit" className="pf-btn pf-btn--primary pf-btn--sm" disabled={busy || !accountId}>{busy ? '解析中…' : '下一步：预览校验'}</button>
        </div>
      </form>}
      {step === 3 && preview && <>
        <dl className="pf-plan-facts">
          <div><dt>数据行</dt><dd>{preview.row_count}</dd></div>
          <div><dt>可入账</dt><dd>{preview.activities.length}</dd></div>
          <div><dt>问题行</dt><dd className={preview.issues.length ? 'is-neg' : 'is-pos'}>{preview.issues.length}</dd></div>
          <div><dt>现金净变化</dt><dd>{signedMoney(preview.net_amount, zen)}</dd></div>
        </dl>
        {preview.issues.length > 0 && <>
          <Notice tone="warn" title="存在问题行，修正 CSV 后再入账">整批导入是原子操作，任何一行有误都不会写入。问题行已在下方源文件中高亮。</Notice>
          <SourceView csv={csv} issues={preview.issues} />
        </>}
        {preview.activities.length > 0 && <TableRegion label="待入账流水预览" className="pf-table-wrap--flat">
          <table className="pf-table pf-table--dense">
            <thead><tr><th scope="col">时间（美东）</th><th scope="col">类型</th><th scope="col">代码</th><th scope="col" className="num">股数</th><th scope="col" className="num">价格</th><th scope="col" className="num">净额</th></tr></thead>
            <tbody>{preview.activities.slice(0, 200).map((a, n) => (
              <tr key={n}>
                <td>{dateTime(a.occurred_at)}</td><td>{activityLabels[a.activity_type]}</td><td>{a.symbol ?? '—'}</td>
                <td className="num">{a.split_ratio ? `×${a.split_ratio}` : quantity(a.qty)}</td>
                <td className="num">{price2(a.price, zen)}</td><td className="num">{signedMoney(a.net_amount, zen)}</td>
              </tr>
            ))}</tbody>
            {preview.activities.length > 200 && <caption>仅显示前 200 行</caption>}
          </table>
        </TableRegion>}
        {error && <Notice tone="error" title="入账失败">{error}</Notice>}
        <div className="pf-editor-foot">
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" onClick={() => setStep(2)}>上一步</button>
          <button type="button" className="pf-btn pf-btn--primary pf-btn--sm" disabled={busy || zen || preview.issues.length > 0 || preview.activities.length === 0} onClick={() => void commit()}>
            {busy ? '入账中…' : `确认入账 ${preview.activities.length} 条`}
          </button>
        </div>
      </>}
      {step === 4 && result && <>
        <Notice tone={result.duplicate ? 'warn' : 'ok'} title={result.duplicate ? '该文件此前已导入' : '导入成功'}>
          {result.duplicate ? '内容与已有批次完全相同，未重复入账。' : `已写入 ${result.activity_count} 条流水，批次 ${result.batch.id}。如有误可在下方「导入批次」一键回滚。`}
        </Notice>
        <div className="pf-editor-foot">
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" onClick={onClose}>收起</button>
          <button type="button" className="pf-btn pf-btn--sm" onClick={restart}>继续导入</button>
        </div>
      </>}
    </section>
  );
}

function SourceView({ csv, issues }: { csv: string; issues: StockCSVImportPreview['issues'] }) {
  const byLine = new Map<number, string[]>();
  for (const issue of issues) byLine.set(issue.row, [...(byLine.get(issue.row) ?? []), `${issue.field ? `${issue.field}：` : ''}${issue.message}`]);
  const lines = csv.split(/\r?\n/);
  const flagged = [...byLine.keys()].sort((a, b) => a - b);
  const visible = new Set<number>([1]);
  for (const line of flagged) for (let i = line - 1; i <= line + 1; i++) if (i >= 1 && i <= lines.length) visible.add(i);
  const ordered = [...visible].sort((a, b) => a - b);
  return (
    <div className="pf-source" role="region" aria-label="CSV 源文件问题行" tabIndex={0}>
      {ordered.map((n, i) => (
        <div key={n} className={byLine.has(n) ? 'is-issue' : undefined}>
          {i > 0 && n - (ordered[i - 1] ?? n) > 1 && <span className="pf-source-gap" aria-hidden="true">⋯</span>}
          <code><span className="pf-source-no">{n}</span>{lines[n - 1] ?? ''}</code>
          {byLine.get(n)?.map((m) => <small key={m}>{m}</small>)}
        </div>
      ))}
    </div>
  );
}

export function BatchList({ batches, accounts, onRolledBack }: { batches: ImportBatch[]; accounts: StockAccount[]; onRolledBack: (text: string) => void }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  if (batches.length === 0) return <p className="pf-muted">暂无导入批次。</p>;
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? id;
  async function rollback(batch: ImportBatch) {
    setBusy(true);
    setError(null);
    try {
      const result = await api.rollbackStockImport(batch.id);
      setConfirm(null);
      bumpStockRevision();
      onRolledBack(`已回滚批次 ${batch.filename}，删除 ${result.deleted_activities} 条流水`);
    } catch (e) {
      setError({ id: batch.id, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <TableRegion label="股票导入批次" className="pf-table-wrap--flat">
      <table className="pf-table pf-table--dense">
        <thead><tr><th scope="col">导入时间</th><th scope="col">文件</th><th scope="col">账户</th><th scope="col">格式</th><th scope="col" className="num">行数</th><th scope="col"><span className="pf-muted">操作</span></th></tr></thead>
        <tbody>{batches.map((b) => (
          <tr key={b.id}>
            <td>{dateTime(b.created_at)}</td><td>{b.filename}</td><td>{name(b.scope_id)}</td><td>{b.source_format}</td>
            <td className="num">{b.row_count}</td>
            <td>
              {confirm === b.id ? <span className="pf-confirm">
                <span>删除该批次全部流水并重放？</span>
                <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => setConfirm(null)}>取消</button>
                <button type="button" className="pf-btn pf-btn--sm pf-btn--danger" disabled={busy} onClick={() => void rollback(b)}>{busy ? '回滚中…' : '确认回滚'}</button>
              </span> : <button type="button" className="pf-btn pf-btn--sm pf-btn--danger" onClick={() => setConfirm(b.id)}><Undo2 size={13} aria-hidden="true" />回滚</button>}
              {error?.id === b.id && <span className="is-neg" role="alert">{error.text}</span>}
            </td>
          </tr>
        ))}</tbody>
      </table>
    </TableRegion>
  );
}
