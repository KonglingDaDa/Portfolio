import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { api } from '../../contracts/api';
import type { ExportFormat, ExportRequest } from '../../contracts/types';
import { describeError } from './labels';

export type ExportTarget =
  | { scope: 'WORKBOOK'; label: string }
  | { scope: 'DAY'; tradingDay: string; label: string }
  | { scope: 'TRADES'; tradeIds: string[]; label: string };

interface Props {
  workbookId: string | null;
  target: ExportTarget;
  onResult: (tone: 'ok' | 'error', text: string) => void;
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // Give the browser a tick to start the download before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportButtons({ workbookId, target, onResult }: Props) {
  const [busy, setBusy] = useState<ExportFormat | null>(null);

  async function run(format: ExportFormat) {
    if (!workbookId) return;
    const request: ExportRequest = { format, scope: target.scope, workbook_id: workbookId };
    if (target.scope === 'DAY') request.trading_day = target.tradingDay;
    if (target.scope === 'TRADES') request.trade_ids = target.tradeIds;
    setBusy(format);
    try {
      const blob = await api.exportJournal(request);
      const stamp = target.scope === 'DAY' ? target.tradingDay : new Date().toISOString().slice(0, 10);
      const filename = `portfolio-${format === 'NOTION' ? 'notion' : 'markdown'}-${target.scope.toLowerCase()}-${stamp}.zip`;
      download(blob, filename);
      onResult('ok', `已导出 ${target.label} → ${filename}`);
    } catch (error) {
      onResult('error', describeError(error, '导出'));
    } finally {
      setBusy(null);
    }
  }

  return <fieldset className="jr-export" aria-label={`导出：${target.label}`}>
    <span className="jr-export-scope" title="导出范围">范围：{target.label}</span>
    {(['MARKDOWN', 'NOTION'] as const).map((format) => <button key={format} type="button" className={`jr-btn ${format === 'NOTION' ? 'jr-btn-ink' : 'jr-btn-primary'}`}
      disabled={!workbookId || busy !== null} onClick={() => void run(format)}>
      {busy === format ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
      {format === 'MARKDOWN' ? '导出 Markdown 包' : '导出 Notion 导入包'}
    </button>)}
  </fieldset>;
}
