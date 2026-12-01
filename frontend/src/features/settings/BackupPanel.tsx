import { useState } from 'react';
import type { FormEvent } from 'react';
import { InfoTip } from '../../components/ui/InfoTip';
import { DownloadCloud, UploadCloud } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { api } from '../../contracts/api';
import type { BackupRestoreResult } from '../../contracts/types';
import { dateTime, errorText } from '../stocks/lib/format';
import { EngineStatus } from './EngineStatus';
import { reloadStockAccounts } from '../stocks/lib/hooks';
import { Modal, Notice, saveBlob } from '../stocks/ui';

const tree = `<数据目录>/              ← 默认 ./state，可用 --state-dir 或 PORTFOLIO_STATE_DIR 指定
├── ledger.db              ← SQLite 账本（交易、复盘、股票流水、设置）
├── ledger.db-wal / -shm   ← WAL 日志，运行中请勿单独复制
└── attachments/           ← 复盘截图与形态示例图`;

function stamp() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function BackupPanel() {
  const { prefs, updatePrefs, reloadWorkbooks } = useAppShell();
  const [downloading, setDownloading] = useState(false);
  const [downloadMessage, setDownloadMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restored, setRestored] = useState<BackupRestoreResult | null>(null);

  async function download() {
    setDownloading(true);
    setDownloadMessage(null);
    try {
      const blob = await api.downloadBackup();
      const name = `portfolio-backup-${stamp()}.zip`;
      saveBlob(blob, name);
      setDownloadMessage({ tone: 'ok', text: `已生成 ${name}（${(blob.size / 1024 / 1024).toFixed(2)} MB），请保存到网盘或移动硬盘。` });
    } catch (e) {
      setDownloadMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setDownloading(false);
    }
  }

  function requestRestore(event: FormEvent) {
    event.preventDefault();
    if (file) setConfirming(true);
  }

  async function restore() {
    if (!file) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const result = await api.restoreBackup(file);
      setRestored(result);
      setConfirming(false);
      setFile(null);
      // Re-sync global state from the restored ledger without unmounting this page.
      const saved = await api.getAppPrefs();
      if (saved.theme !== prefs.theme || saved.unit !== prefs.unit || saved.zen_mode !== prefs.zen_mode || saved.show_stocks_section !== prefs.show_stocks_section) {
        await updatePrefs(saved);
      }
      reloadWorkbooks();
      reloadStockAccounts();
    } catch (e) {
      setRestoreError(errorText(e));
    } finally {
      setRestoring(false);
    }
  }

  return (
    <>
      <article className="pf-card">
        <div className="pf-card-head"><div><h2 className="st-heading">本地单真源数据目录<InfoTip content="所有数据只存在本机这一个目录里，没有云端副本。" label="本地单真源数据目录说明" /></h2></div></div>
        <EngineStatus />
        <figure aria-label="数据目录结构"><pre className="st-tree">{tree}</pre></figure>
        <div style={{ marginBlockStart: '.9rem', display: 'grid', gap: '.5rem' }}>
          <h3 className="pf-section-title">Windows ↔ Mac 迁移与网盘同步</h3>
          <ol className="st-steps">
            <li><strong>推荐：整包备份迁移。</strong>在旧电脑点「下载完整数据备份」，到新电脑打开 Portfolio 后「从备份包恢复」。备份是一致性快照，运行中也可安全导出。</li>
            <li><strong>网盘共享目录：</strong>把数据目录放进 iCloud / OneDrive / 坚果云，用 <code>--state-dir</code> 或环境变量 <code>PORTFOLIO_STATE_DIR</code> 指向它。</li>
            <li><strong>务必只在一台电脑上同时运行。</strong>两台同时打开同一个 SQLite 账本会产生同步冲突；切换前先退出程序并等待网盘同步完成。</li>
          </ol>
        </div>
      </article>
      <div className="pf-grid-2 st-backup-grid">
        <article className="pf-card st-backup-card">
          <div className="pf-card-head" style={{ marginBlockEnd: 0 }}><div><h2 className="st-heading">导出完整数据备份<InfoTip content="ledger.db 一致性快照 + 全部附件，打包为 .zip" label="导出完整数据备份说明" /></h2></div></div>
          <div className="st-backup-summary" aria-label="备份包内容">
            <DownloadCloud size={24} aria-hidden="true" />
            <span>账本 + 全部附件</span>
            <small>一致性快照 · ZIP</small>
          </div>
          <button type="button" className="pf-btn pf-btn--primary st-backup-action" disabled={downloading} onClick={() => void download()}>
            <DownloadCloud size={15} aria-hidden="true" />{downloading ? '正在打包…' : '一键下载完整数据备份 (.zip)'}
          </button>
          {downloadMessage && <Notice tone={downloadMessage.tone}>{downloadMessage.text}</Notice>}
        </article>
        <article className="pf-card st-backup-card">
          <div className="pf-card-head" style={{ marginBlockEnd: 0 }}><div><h2 className="st-heading">从备份包恢复<InfoTip content="用备份包整体替换当前账本与附件" label="从备份包恢复说明" /></h2></div></div>
          <form className="pf-form st-backup-restore" onSubmit={requestRestore}>
            <label className="pf-drop">
              <UploadCloud size={22} aria-hidden="true" />
              <span>{file ? `已选择：${file.name}（${(file.size / 1024 / 1024).toFixed(2)} MB）` : '选择 portfolio-backup-*.zip'}</span>
              <input type="file" accept=".zip,application/zip" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setRestored(null); setRestoreError(null); }} />
            </label>
            <button type="submit" className="pf-btn pf-btn--danger st-backup-action" disabled={!file || restoring}>从备份包恢复 (.zip)</button>
          </form>
          {restoreError && !confirming && <Notice tone="error" title="恢复失败，当前数据未改动">{restoreError}</Notice>}
          {restored && <Notice tone="ok" title="恢复完成">
            表结构版本 v{restored.info.schema_version} · 附件 {restored.info.attachment_count} 个 · 备份时间 {dateTime(restored.info.created_at)}。
            工作表、股票账户与界面偏好已重新读取。{restored.restart_required ? '请重启 Portfolio 程序使全部数据生效。' : ''}
          </Notice>}
        </article>
      </div>
      <Modal open={confirming} title="用备份包覆盖当前全部数据？" onClose={() => { if (!restoring) { setConfirming(false); setRestoreError(null); } }}>
        <Notice tone="warn" title="此操作会替换当前账本">当前所有交易、复盘、股票流水、设置与附件都将被备份包内容替换。建议先下载一份当前数据的备份。</Notice>
        <p className="pf-muted">文件：{file?.name}</p>
        {restoreError && <Notice tone="error" title="恢复失败，当前数据未改动">{restoreError}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" disabled={restoring} onClick={() => { setConfirming(false); setRestoreError(null); }}>取消</button>
          <button type="button" className="pf-btn" disabled={restoring || downloading} onClick={() => void download()}>先下载当前备份</button>
          <button type="button" className="pf-btn pf-btn--danger" disabled={restoring} onClick={() => void restore()}>{restoring ? '恢复中…' : '确认恢复'}</button>
        </div>
      </Modal>
    </>
  );
}
