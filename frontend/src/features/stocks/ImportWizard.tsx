import { useState } from 'react';
import type { FormEvent } from 'react';
import { Download, FileUp, Undo2 } from 'lucide-react';
import { api } from '../../contracts/api';
import type { CSVSourceFormat, ImportBatch, StockAccount, StockCSVImportCommit, StockCSVImportInput, StockCSVImportPreview } from '../../contracts/types';
import { activityLabels } from './ActivityForm';
import { dateTime, errorText, quantity, signedMoney, price } from './lib/format';
import { Notice, TableRegion, saveBlob } from './ui';

const formats: CSVSourceFormat[] = ['CUSTOM', 'IBKR', 'TRADINGVIEW', 'TRADOVATE', 'NINJATRADER'];
const mappable = ['activity_type', 'symbol', 'occurred_at', 'qty', 'price', 'fee', 'net_amount', 'split_ratio', 'notes_md'] as const;
const template = `activity_type,symbol,occurred_at,qty,price,fee,net_amount,split_ratio,notes_md
DEPOSIT,,2026-01-02 09:30:00,,,,10000,,入金
BUY,AAPL,2026-01-05 10:15:00,10,200,5,-2005,,
SPLIT,AAPL,2026-02-01,,,,0,2,1 拆 2
DIVIDEND,AAPL,2026-02-15,,,,20,,税后股息
`;

type Step = 'upload' | 'preview' | 'done';

export function ImportWizard({ accounts, defaultAccount, zen, onCommitted }: {
  accounts: StockAccount[]; defaultAccount: string; zen: boolean; onCommitted: () => void;
}) {
  const [step, setStep] = useState<Step>('upload');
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

  async function runPreview(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setPreview(await api.previewStockImport(input()));
      setStep('preview');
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
      setStep('done');
      onCommitted();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const writable = accounts.filter((a) => !a.is_archived);
  return (
    <div className="pf-form">
      <ol className="pf-steps" aria-label="导入步骤">
        <li aria-current={step === 'upload' ? 'step' : undefined}>1 选择文件</li>
        <li aria-current={step === 'preview' ? 'step' : undefined}>2 预览校验</li>
        <li aria-current={step === 'done' ? 'step' : undefined}>3 入账完成</li>
      </ol>
      {step === 'upload' && <form className="pf-form" onSubmit={runPreview}>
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
        <label className="pf-drop">
          <FileUp size={22} aria-hidden="true" />
          <span>{filename ? `已选择：${filename}` : '选择券商导出的 CSV 文件，或在下方粘贴内容'}</span>
          <input type="file" accept=".csv,text/csv" onChange={(e) => void loadFile(e.target.files?.[0])} />
        </label>
        <label className="pf-field">CSV 内容
          <textarea value={csv} onChange={(e) => setCSV(e.target.value)} rows={6} spellCheck={false} className="pf-code" placeholder={template} />
          <small>必需列：activity_type、occurred_at、net_amount（入金为正、买入为负）。支持 BOT/SLD/DIV 等常见别名。</small>
        </label>
        <details>
          <summary className="pf-muted" style={{ cursor: 'pointer' }}>自定义列映射（列名不同时填写）</summary>
          <div className="pf-form-grid" style={{ marginBlockStart: '.6rem' }}>
            {mappable.map((key) => <label key={key} className="pf-field">{key}
              <input value={mapping[key] ?? ''} placeholder="CSV 中的列名" onChange={(e) => setMapping((m) => ({ ...m, [key]: e.target.value }))} />
            </label>)}
          </div>
        </details>
        {error && <Notice tone="error" title="预览失败">{error}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={() => saveBlob(new Blob([`\ufeff${template}`], { type: 'text/csv' }), 'stock-activities-template.csv')}>
            <Download size={14} aria-hidden="true" />下载模板
          </button>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={busy || !csv.trim() || !accountId}>{busy ? '解析中…' : '预览校验'}</button>
        </div>
      </form>}
      {step === 'preview' && preview && <>
        <div className="pf-dl">
          <div><dt>数据行</dt><dd>{preview.row_count}</dd></div>
          <div><dt>可入账</dt><dd>{preview.activities.length}</dd></div>
          <div><dt>问题行</dt><dd className={preview.issues.length ? 'is-neg' : ''}>{preview.issues.length}</dd></div>
          <div><dt>现金净变化</dt><dd>{signedMoney(preview.net_amount, zen)}</dd></div>
        </div>
        {preview.issues.length > 0 && <>
          <Notice tone="warn" title="存在问题行，修正 CSV 后再入账">整批导入是原子操作，任何一行有误都不会写入。</Notice>
          <TableRegion label="导入问题">
            <table className="pf-table">
              <thead><tr><th scope="col" className="num">行</th><th scope="col">字段</th><th scope="col">代码</th><th scope="col">说明</th></tr></thead>
              <tbody>{preview.issues.map((i, n) => <tr key={n}><td className="num">{i.row}</td><td>{i.field || '—'}</td><td>{i.code}</td><td>{i.message}</td></tr>)}</tbody>
            </table>
          </TableRegion>
        </>}
        {preview.activities.length > 0 && <TableRegion label="待入账流水预览">
          <table className="pf-table">
            <thead><tr><th scope="col">时间（美东）</th><th scope="col">类型</th><th scope="col">代码</th><th scope="col" className="num">股数</th><th scope="col" className="num">价格</th><th scope="col" className="num">净额</th></tr></thead>
            <tbody>{preview.activities.slice(0, 200).map((a, n) => (
              <tr key={n}>
                <td>{dateTime(a.occurred_at)}</td><td>{activityLabels[a.activity_type]}</td><td>{a.symbol ?? '—'}</td>
                <td className="num">{a.split_ratio ? `×${a.split_ratio}` : quantity(a.qty)}</td>
                <td className="num">{price(a.price, zen)}</td><td className="num">{signedMoney(a.net_amount, zen)}</td>
              </tr>
            ))}</tbody>
            {preview.activities.length > 200 && <caption>仅显示前 200 行</caption>}
          </table>
        </TableRegion>}
        {error && <Notice tone="error" title="入账失败">{error}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={() => setStep('upload')}>返回修改</button>
          <button type="button" className="pf-btn pf-btn--primary" disabled={busy || preview.issues.length > 0 || preview.activities.length === 0} onClick={() => void commit()}>
            {busy ? '入账中…' : `确认入账 ${preview.activities.length} 条`}
          </button>
        </div>
      </>}
      {step === 'done' && result && <>
        <Notice tone={result.duplicate ? 'warn' : 'ok'} title={result.duplicate ? '该文件此前已导入' : '导入成功'}>
          {result.duplicate ? '内容与已有批次完全相同，未重复入账。' : `已写入 ${result.activity_count} 条流水，批次 ${result.batch.id}。如有误可在下方「导入批次」一键回滚。`}
        </Notice>
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn" onClick={() => { setStep('upload'); setCSV(''); setFilename(''); setPreview(null); setResult(null); }}>继续导入</button>
        </div>
      </>}
    </div>
  );
}

export function BatchList({ batches, accounts, onRollback }: { batches: ImportBatch[]; accounts: StockAccount[]; onRollback: (b: ImportBatch) => void }) {
  if (batches.length === 0) return <p className="pf-muted">暂无导入批次。</p>;
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? id;
  return (
    <TableRegion label="股票导入批次">
      <table className="pf-table">
        <thead><tr><th scope="col">导入时间</th><th scope="col">文件</th><th scope="col">账户</th><th scope="col">格式</th><th scope="col" className="num">行数</th><th scope="col"><span className="pf-muted">操作</span></th></tr></thead>
        <tbody>{batches.map((b) => (
          <tr key={b.id}>
            <td>{dateTime(b.created_at)}</td><td>{b.filename}</td><td>{name(b.scope_id)}</td><td>{b.source_format}</td>
            <td className="num">{b.row_count}</td>
            <td><button type="button" className="pf-btn pf-btn--sm pf-btn--danger" onClick={() => onRollback(b)}><Undo2 size={13} aria-hidden="true" />回滚</button></td>
          </tr>
        ))}</tbody>
      </table>
    </TableRegion>
  );
}
