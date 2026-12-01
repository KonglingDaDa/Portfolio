import { useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { Download, FileSpreadsheet, History as HistoryIcon, Loader2, RotateCcw, Sparkles, Upload } from 'lucide-react';
import { api } from '../../contracts/api';
import type { CSVImportCommit, CSVImportInput, CSVImportPreview, CSVSourceFormat, Workbook } from '../../contracts/types';
import { sumDecimals, toFixed } from '../statistics/shared/decimal';
import { fmtETDateTime, fmtMoney, fmtPrice, fmtQty, fmtR, toneClass } from '../statistics/shared/format';
import { errorText, useApi } from '../statistics/shared/hooks';
import { timeZones } from '../statistics/shared/time';
import { DirectionBadge, Empty, ErrorBanner, Loading } from '../statistics/shared/ui';

const formats: { value: CSVSourceFormat; label: string; hint: string }[] = [
  { value: 'CUSTOM', label: '通用 / 自定义映射', hint: '自动识别常见列名，可手动指定字段映射' },
  { value: 'IBKR', label: 'IBKR 盈透', hint: 'Flex Query / Activity Statement 的 Trades 区块' },
  { value: 'TRADINGVIEW', label: 'TradingView', hint: 'Paper Trading / 券商面板导出的成交记录' },
  { value: 'TRADOVATE', label: 'Tradovate', hint: 'Fills 或 Performance（买卖配对）导出' },
  { value: 'NINJATRADER', label: 'NinjaTrader', hint: 'Executions 或 Trades 导出' },
];

const mappingFields: { key: string; label: string; group: 'fill' | 'trip' }[] = [
  { key: 'symbol', label: '品种 Symbol', group: 'fill' }, { key: 'executed_at', label: '成交时间', group: 'fill' },
  { key: 'date', label: '成交日期（时间列不含日期时）', group: 'fill' }, { key: 'action', label: '买卖方向', group: 'fill' },
  { key: 'qty', label: '数量', group: 'fill' }, { key: 'price', label: '成交价', group: 'fill' }, { key: 'fee', label: '手续费', group: 'fill' },
  { key: 'account', label: '账户', group: 'fill' }, { key: 'status', label: '订单状态', group: 'fill' }, { key: 'note', label: '备注', group: 'fill' },
  { key: 'entry_time', label: '入场时间', group: 'trip' }, { key: 'exit_time', label: '出场时间', group: 'trip' },
  { key: 'entry_price', label: '入场价', group: 'trip' }, { key: 'exit_price', label: '出场价', group: 'trip' },
  { key: 'buy_time', label: '买入时间', group: 'trip' }, { key: 'sell_time', label: '卖出时间', group: 'trip' },
  { key: 'buy_price', label: '买入价', group: 'trip' }, { key: 'sell_price', label: '卖出价', group: 'trip' },
];

const sampleCSV = `Symbol,Executed At,Action,Qty,Price,Fee,Note
MESZ6,2026-11-24 09:41:05,BUY,2,6052.25,1.70,首仓
MESZ6,2026-11-24 09:47:30,BUY,1,6049.50,0.85,加仓
MESZ6,2026-11-24 10:12:10,SELL,3,6061.00,2.55,目标位离场
MNQZ6,2026-11-24 13:05:00,SELL,1,21020.25,0.85,
MNQZ6,2026-11-24 13:21:40,BUY,1,21031.75,0.85,止损
`;

function splitRecord(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted; }
    else if (ch === delim && !quoted) { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Header plus the first `sample` data records, honoring quotes. The delimiter is whichever of
 * , \t ; yields most header columns. Parsed locally for the mapping UI and the AI sample.
 */
function readRows(text: string, sample: number): { header: string[]; rows: string[][] } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  const first = lines[0] ?? '';
  const delim = [',', '\t', ';'].reduce((best, d) => (splitRecord(first, d).length > splitRecord(first, best).length ? d : best), ',');
  const header = splitRecord(first, delim);
  const rows = lines.slice(1, 1 + sample).map((l) => splitRecord(l, delim).slice(0, header.length));
  return { header, rows };
}

function readHeader(text: string): string[] {
  return readRows(text, 0).header.filter(Boolean);
}

// Account-like data never leaves the browser: an account column is masked whole, and any
// long digit run elsewhere (account / order numbers) becomes *** unless it is a timestamp.
const accountHeader = /account|acct|账户|账号|帐户|帳戶|client|customer|user.?id|login/i;
const longDigits = /^[A-Za-z]{0,4}[-_]?\d{6,}$/;
const temporal = /^(?:(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:\d{4}|\d{6})?|1\d{9}(?:\d{3})?)$/;
function maskCell(header: string, cell: string): string {
  if (!cell) return cell;
  if (accountHeader.test(header)) return '***';
  const v = cell.trim();
  return longDigits.test(v) && !temporal.test(v) ? '***' : cell;
}

/** /ai/suggest-csv-mapping body: real header names and three masked sample rows. */
function mappingSample(text: string) {
  const { header, rows } = readRows(text, 3);
  return { headers: header, sample_rows: rows.map((r) => header.map((h, i) => maskCell(h, r[i] ?? ''))) };
}

interface AIMappingNote { applied: number; dropped: string[]; warnings: string[]; zone: string | null; zenRedacted: boolean }

const steps = ['选择文件', '格式与映射', '试算预览', '确认导入', '批次记录'];

export function CsvImport({ workbooks, defaultWorkbookId, zen, onViewBatch }: {
  workbooks: Workbook[]; defaultWorkbookId: string | null; zen: boolean; onViewBatch: (batchId: string) => void;
}) {
  const openBooks = workbooks.filter((w) => !w.is_archived);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [format, setFormat] = useState<CSVSourceFormat>('CUSTOM');
  const [zone, setZone] = useState('America/New_York');
  const [bookId, setBookId] = useState(defaultWorkbookId ?? openBooks.find((w) => w.kind === 'LIVE')?.id ?? openBooks[0]?.id ?? '');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<CSVImportPreview | null>(null);
  const [committed, setCommitted] = useState<CSVImportCommit | null>(null);
  const [busy, setBusy] = useState<'preview' | 'commit' | 'ai' | null>(null);
  const [aiNote, setAINote] = useState<AIMappingNote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);
  const [rollbackMsg, setRollbackMsg] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const batches = useApi((signal) => api.listTradeImportBatches(signal), []);
  const headers = useMemo(() => (file ? readHeader(file.text) : []), [file]);

  let step = Number(Boolean(file));
  if (preview) step = 2;
  if (committed) step = 4;
  const resetResults = () => { setPreview(null); setCommitted(null); setError(null); };

  async function loadFile(f: File) {
    resetResults();
    if (f.size > 8 * 1024 * 1024) { setError('文件超过 8 MB 上限，请按日期拆分后分批导入。'); return; }
    setFile({ name: f.name, text: await f.text() });
    setMapping({});
    setAINote(null);
  }

  async function suggestMapping() {
    if (!file) return;
    setBusy('ai'); setError(null); setAINote(null);
    try {
      const r = await api.suggestCSVMapping({ domain: 'INTRADAY', ...mappingSample(file.text) });
      const known = new Set(mappingFields.map((f) => f.key));
      const columns = new Set(headers);
      const picked: Record<string, string> = {};
      const dropped: string[] = [];
      for (const [field, column] of Object.entries(r.column_mapping)) {
        if (known.has(field) && columns.has(column)) picked[field] = column;
        else dropped.push(`${field} → ${column}`);
      }
      const zoneOK = r.date_time_zone ? timeZones.some((z) => z.value === r.date_time_zone) : false;
      resetResults();
      setFormat('CUSTOM');
      setMapping(picked);
      if (zoneOK && r.date_time_zone) setZone(r.date_time_zone);
      const warnings = [...r.warnings];
      if (r.date_time_zone && !zoneOK) warnings.push(`推荐时区 ${r.date_time_zone} 不在可选列表中，请手动选择。`);
      setAINote({ applied: Object.keys(picked).length, dropped, warnings, zone: zoneOK ? r.date_time_zone ?? null : null, zenRedacted: r.zen_redacted });
    } catch (e) {
      setError(`AI 表头识别失败：${errorText(e)}`);
    } finally { setBusy(null); }
  }

  function input(): CSVImportInput | null {
    if (!file || !bookId) return null;
    const out: CSVImportInput = { workbook_id: bookId, filename: file.name, csv: file.text, source_format: format, date_time_zone: zone };
    const picked = Object.fromEntries(Object.entries(mapping).filter(([, v]) => v));
    if (Object.keys(picked).length) out.column_mapping = picked;
    return out;
  }

  async function runPreview() {
    const body = input();
    if (!body) return;
    setBusy('preview'); setError(null); setCommitted(null);
    try { setPreview(await api.previewTradeImport(body)); } catch (e) { setPreview(null); setError(errorText(e)); } finally { setBusy(null); }
  }
  async function runCommit() {
    const body = input();
    if (!body) return;
    setBusy('commit'); setError(null);
    try { setCommitted(await api.commitTradeImport(body)); batches.reload(); } catch (e) { setError(errorText(e)); } finally { setBusy(null); }
  }
  async function rollback(id: string) {
    if (armed !== id) { setArmed(id); return; }
    setArmed(null);
    try {
      const r = await api.rollbackTradeImport(id);
      setRollbackMsg(`已撤销批次：删除 ${r.deleted_trades} 笔交易、${r.deleted_executions} 条成交腿。`);
      if (committed?.batch.id === id) setCommitted(null);
      batches.reload();
    } catch (e) { setRollbackMsg(`撤销失败：${errorText(e)}`); }
  }
  function downloadSample() {
    const url = URL.createObjectURL(new Blob([sampleCSV], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'portfolio-sample-fills.csv'; a.click();
    URL.revokeObjectURL(url);
  }

  const onDrop = (e: DragEvent) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) void loadFile(f); };
  const totalNet = preview ? toFixed(sumDecimals(preview.trades.map((t) => t.net_pnl)), 2) : null;
  const tripMode = Object.entries(mapping).some(([k, v]) => v && mappingFields.find((f) => f.key === k)?.group === 'trip');

  return (
    <div className="ix-csv">
      <ol className="ix-steps" aria-label="导入步骤">
        {steps.map((s, i) => <li key={s} className={[i < step && 'is-done', i === step && 'is-current'].filter(Boolean).join(' ')} aria-current={i === step ? 'step' : undefined}>
          <span>{i + 1}</span>{s}</li>)}
      </ol>

      <div className="ix-csv-grid">
        <section className="ix-card" aria-labelledby="ix-csv-src">
          <div className="ix-card-head">
            <h2 id="ix-csv-src"><FileSpreadsheet size={17} aria-hidden="true" />交割单文件与格式</h2>
            <button type="button" className="ix-btn ix-btn-sm ix-btn-ghost" onClick={downloadSample}><Download size={14} aria-hidden="true" />示例 CSV</button>
          </div>
          <div className={`ix-drop ix-drop-csv${over ? ' is-over' : ''}`}>
            <button type="button" className="ix-drop-empty" onClick={() => picker.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
              <Upload size={20} aria-hidden="true" />
              {file ? <><b>{file.name}</b><small>{headers.length} 列 · {file.text.split(/\r?\n/).filter((l) => l.trim()).length - 1} 行数据 · 点击更换</small></>
                : <><b>拖入或点击选择 CSV 交割单</b><small>支持逗号 / Tab / 分号分隔，单文件 ≤ 8 MB</small></>}
            </button>
            <input ref={picker} type="file" accept=".csv,.txt,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void loadFile(f); e.target.value = ''; }} />
          </div>
          <div className="ix-form-grid">
            <label className="ix-field"><span>导入到工作表</span>
              <select className="ix-select" value={bookId} onChange={(e) => { setBookId(e.target.value); resetResults(); }}>
                {openBooks.map((w) => <option key={w.id} value={w.id}>{w.name} · {w.kind}</option>)}
              </select></label>
            <label className="ix-field"><span>源格式</span>
              <select className="ix-select" value={format} onChange={(e) => { setFormat(e.target.value as CSVSourceFormat); resetResults(); }}>
                {formats.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
              </select>
              <small className="ix-hint">{formats.find((f) => f.value === format)?.hint}</small></label>
            <label className="ix-field"><span>无时区时间按</span>
              <select className="ix-select" value={zone} onChange={(e) => { setZone(e.target.value); resetResults(); }}>
                {timeZones.map((z) => <option key={z.value} value={z.value}>{z.label}</option>)}
              </select></label>
          </div>
          {file && headers.length > 0 && <div className="ix-ai-map">
            <button type="button" className="ix-btn ix-btn-sm ix-ai-btn" disabled={busy !== null} onClick={() => void suggestMapping()}
              title="在本地解析表头与前 3 行（账号类长串数字先打码为 ***），交由 AI 推荐字段映射与时区">
              {busy === 'ai' ? <Loader2 size={14} className="ix-spin" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}{busy === 'ai' ? '识别中…' : 'AI 智能识别表头映射'}
            </button>
            <small className="ix-hint">仅发送表头与前 3 行样本，账号类长数字已在本地打码。</small>
          </div>}
          {aiNote && <div className="ix-ai-note" role="status">
            <b><Sparkles size={13} aria-hidden="true" />已切换到「通用 / 自定义映射」并填入 {aiNote.applied} 个字段{aiNote.zone ? ` · 时区 ${aiNote.zone}` : ''}</b>
            {aiNote.zenRedacted && <span className="ix-tag">隐私脱敏</span>}
            {aiNote.warnings.length > 0 && <ul>{aiNote.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
            {aiNote.dropped.length > 0 && <small className="ix-hint">已忽略无法对应的建议：{aiNote.dropped.join('，')}</small>}
            <small className="ix-hint">请在下方「字段映射」核对后再试算预览。</small>
          </div>}
          {format === 'CUSTOM' && file && <details className="ix-mapping" open={headers.length > 0}>
            <summary>字段映射 <em>留空 = 按常见列名自动识别{tripMode ? ' · 当前为买卖配对模式' : ''}</em></summary>
            <div className="ix-form-grid ix-form-grid-3">
              {mappingFields.map((f) => <label key={f.key} className="ix-field"><span>{f.label}{f.group === 'trip' && <em>配对导出</em>}</span>
                <select className="ix-select" value={mapping[f.key] ?? ''} onChange={(e) => { setMapping({ ...mapping, [f.key]: e.target.value }); resetResults(); }}>
                  <option value="">自动</option>
                  {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                </select></label>)}
            </div>
          </details>}
          <div className="ix-actions">
            <button type="button" className="ix-btn" disabled={!file || !bookId || busy !== null} onClick={() => void runPreview()}>
              {busy === 'preview' ? <Loader2 size={15} className="ix-spin" aria-hidden="true" /> : <FileSpreadsheet size={15} aria-hidden="true" />}试算预览</button>
            <button type="button" className="ix-btn ix-btn-primary" disabled={!preview || preview.issues.length > 0 || preview.trades.length === 0 || busy !== null || committed !== null}
              onClick={() => void runCommit()}>
              {busy === 'commit' ? <Loader2 size={15} className="ix-spin" aria-hidden="true" /> : <Upload size={15} aria-hidden="true" />}确认导入 {preview ? `${preview.trades.length} 笔` : ''}</button>
          </div>
          {error && <ErrorBanner message={error} />}
          {committed && <div className="ix-success" role="status">
            {committed.duplicate ? <>该文件此前已导入（批次 {committed.batch.filename}），未重复写入，现有 {committed.trade_count} 笔。</>
              : <>导入成功：写入 {committed.trade_count} 笔交易（{committed.batch.row_count} 行）。</>}
            <button type="button" className="ix-link" onClick={() => onViewBatch(committed.batch.id)}>在交易历史中查看</button>
          </div>}
        </section>

        <section className="ix-card" aria-labelledby="ix-csv-batches">
          <div className="ix-card-head">
            <h2 id="ix-csv-batches"><HistoryIcon size={17} aria-hidden="true" />最近导入批次</h2>
            <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" onClick={batches.reload}><RotateCcw size={13} aria-hidden="true" />刷新</button>
          </div>
          {rollbackMsg && <p className="ix-notice" role="status">{rollbackMsg}</p>}
          {batches.error && <ErrorBanner message={batches.error} onRetry={batches.reload} />}
          {batches.loading && !batches.data && <Loading />}
          {batches.data?.length === 0 && <Empty title="还没有导入批次">导入后可在此一键撤销整批。</Empty>}
          <ul className="ix-batches">
            {batches.data?.slice(0, 12).map((b) => <li key={b.id}>
              <div><b>{b.filename || '(未命名)'}</b><small>{b.source_format} · {b.row_count} 行 · {fmtETDateTime(b.created_at)} ET</small></div>
              <button type="button" className="ix-link" onClick={() => onViewBatch(b.id)}>查看</button>
              <button type="button" className={`ix-btn ix-btn-sm ix-btn-danger${armed === b.id ? ' is-armed' : ''}`} onClick={() => void rollback(b.id)}
                onBlur={() => setArmed((a) => (a === b.id ? null : a))}>{armed === b.id ? '确认撤销整批？' : '一键撤销'}</button>
            </li>)}
          </ul>
        </section>
      </div>

      {preview && <section className="ix-card" aria-labelledby="ix-csv-preview">
        <div className="ix-card-head">
          <div><h2 id="ix-csv-preview">试算结果</h2>
            <p className="ix-card-sub">读取 {preview.row_count} 行 → 聚合为 {preview.trades.length} 笔 Round-trip · 合计净盈亏 <b className={toneClass(totalNet)}>{fmtMoney(totalNet, zen)}</b> · {preview.issues.length} 条异常</p></div>
        </div>
        {preview.issues.length > 0 && <>
          <p className="ix-notice">存在异常时不能导入。请修正源文件、调整映射或在设置中补充品种后重新试算。</p>
          <h3 id="ix-issue-cap" className="ix-scroll-title">异常告警</h3>
          <section className="ix-table-wrap ix-scroll-y" aria-labelledby="ix-issue-cap">
            <table className="ix-table" aria-labelledby="ix-issue-cap">
              <thead><tr><th scope="col" className="ix-num">行号</th><th scope="col">字段</th><th scope="col">代码</th><th scope="col">说明</th></tr></thead>
              <tbody>{preview.issues.map((i, n) => <tr key={`${i.row}-${n}`}><td className="ix-num">{i.row}</td><td>{i.field || '—'}</td><td><span className="ix-tag ix-tag-warn">{i.code}</span></td><td>{i.message}</td></tr>)}</tbody>
            </table>
          </section>
        </>}
        {preview.trades.length > 0 && <><h3 id="ix-trip-cap" className="ix-scroll-title">聚合后的交易（未写入）</h3>
        <section className="ix-table-wrap ix-scroll-y" aria-labelledby="ix-trip-cap">
          <table className="ix-table" aria-labelledby="ix-trip-cap">
            <thead><tr><th scope="col">开仓 (ET)</th><th scope="col">品种</th><th scope="col">方向</th><th scope="col" className="ix-num">手数</th>
              <th scope="col" className="ix-num">入场 → 出场</th><th scope="col" className="ix-num">手续费</th><th scope="col" className="ix-num">净盈亏</th><th scope="col" className="ix-num">R</th><th scope="col" className="ix-num">成交腿</th></tr></thead>
            <tbody>{preview.trades.map((t, n) => <tr key={`${t.opened_at}-${n}`}>
              <td>{fmtETDateTime(t.opened_at)}</td><td><b>{t.symbol}</b> <span className="ix-quiet">{t.raw_symbol === t.symbol ? '' : t.raw_symbol}</span></td>
              <td><DirectionBadge direction={t.direction} /></td><td className="ix-num">{fmtQty(t.total_qty)}</td>
              <td className="ix-num">{fmtPrice(t.avg_entry_price, zen)} → {fmtPrice(t.avg_exit_price, zen)}</td><td className="ix-num">{fmtMoney(t.total_fees, zen, false)}</td>
              <td className={`ix-num ${toneClass(t.net_pnl)}`}>{t.closed_at ? fmtMoney(t.net_pnl, zen) : '持仓中'}</td><td className="ix-num">{fmtR(t.realized_r)}</td>
              <td className="ix-num">{t.executions.length}</td></tr>)}</tbody>
          </table>
        </section></>}
      </section>}
    </div>
  );
}
