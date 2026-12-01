import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, ArrowUpRight, Check, Copy, Images, Layers, Loader2, Pencil, Trash2 } from 'lucide-react';
import { AttachmentLightbox } from '../../components/attachments/AttachmentLightbox';
import { AttachmentStrip } from '../../components/attachments/AttachmentStrip';
import { PriceRuler } from '../../components/ui/PriceRuler';
import { api } from '../../contracts/api';
import type { Decimal, TradeDetail, Workbook } from '../../contracts/types';
import { Markdown } from '../journal/Markdown';
import { neg, parseDec, sign, toFixed } from '../statistics/shared/decimal';
import { fmtMoney, fmtPrice, fmtQty, fmtR, holdMinutes, toneClass } from '../statistics/shared/format';
import { errorText } from '../statistics/shared/hooks';
import { holdLabel, sessionName, UNSET_FILTER, weekdayName } from '../statistics/shared/labels';
import { AdherenceBadge, DirectionBadge, ErrorBanner, GradeBadge, Loading, StyleBadge } from '../statistics/shared/ui';
import { etDate, etFull, holdBucketOf, positionPath, sessionOf, splitTradeNotes } from './dossier';
import { QuickEdit } from './QuickEdit';

interface Props {
  id: string; zen: boolean; workbooks: readonly Workbook[];
  onEdit: (id: string) => void; onDeleted: (id: string) => void; onOpenDay: (trade: TradeDetail) => void;
  onUpdated: (trade: TradeDetail) => void; onFilter: (patch: Record<string, string>) => void;
  /** Called once, after the loaded dossier has rendered (the list uses it to scroll the dossier into view). */
  onReady?: (id: string) => void;
}

const negR = (value: Decimal | null) => { const d = parseDec(value); return d && sign(d) > 0 ? fmtR(toFixed(neg(d), 6)) : fmtR(value); };
/** How the realized R was obtained (or why it is missing). */
function rModeLabel(t: TradeDetail) {
  if (t.realized_r !== null) return t.is_manual_r ? '手填 R' : '按首仓止损精算';
  return t.closed_at ? '缺 R：未填初始止损' : '持仓中';
}

/**
 * Flat Bento dossier of one trade: every TradeDetail field (38) grouped into an eyebrow, three core
 * tiles, the scale-in split, the fill timeline with position path, rendered notes and the gallery.
 */
export function TradeDetailPanel({ id, zen, workbooks, onEdit, onDeleted, onOpenDay, onUpdated, onFilter, onReady }: Props) {
  const [trade, setTrade] = useState<TradeDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [noteImage, setNoteImage] = useState<{ src: string; alt: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.getTrade(id, controller.signal).then((result) => { if (!controller.signal.aborted && result.id === id) setTrade(result); },
      (e: unknown) => { if (!controller.signal.aborted) setError(errorText(e)); });
    return () => controller.abort();
  }, [id]);

  const loaded = trade !== null;
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => { if (loaded) ready.current?.(id); }, [loaded, id]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 2400);
    return () => window.clearTimeout(timer);
  }, [flash]);

  async function remove() {
    if (!armed) { setArmed(true); return; }
    setDeleting(true);
    try { await api.deleteTrade(id); onDeleted(id); } catch (e) { setError(errorText(e)); setDeleting(false); setArmed(false); }
  }
  async function copyId(value: string) {
    try { await navigator.clipboard.writeText(value); setFlash('交易 ID 已复制'); } catch { setFlash(`复制失败，请手动选择：${value}`); }
  }

  if (error && !trade) return <ErrorBanner message={error} />;
  if (!trade) return <Loading label="正在读取交易档案…" />;

  const t = trade;
  const book = workbooks.find((w) => w.id === t.workbook_id);
  const notes = splitTradeNotes(t.notes_md);
  const path = positionPath(t);
  const crossDay = t.closed_at !== null && etDate(t.opened_at) !== etDate(t.closed_at);
  const session = sessionOf(t.opened_at);
  const hold = holdBucketOf(t.opened_at, t.closed_at);
  const rMode = rModeLabel(t);
  const qtyStory = path.firstQty && path.maxQty && path.firstQty !== path.maxQty ? `${path.firstQty} → ${path.maxQty} 手` : `${fmtQty(t.total_qty)} 手`;
  const titleId = `dz-${t.id}`;

  return (
    <article className="dz" aria-labelledby={titleId}>
      <header className="dz-head">
        <div className="dz-id">
          <h2 id={titleId} className="dz-title"><b>{t.trading_day}</b><span>{weekdayName(t.weekday)}</span>
            <span className="dz-sym">{t.symbol}{t.raw_symbol !== t.symbol && <small>{t.raw_symbol}</small>}</span></h2>
          <span className="dz-book" title={`工作表 ID ${t.workbook_id}`}><Layers size={12} aria-hidden="true" />{book ? `${book.name} · ${book.kind}` : t.workbook_id}</span>
          <DirectionBadge direction={t.direction} /><StyleBadge style={t.trade_style} /><GradeBadge grade={t.grade} size="sm" /><AdherenceBadge value={t.plan_adherence} />
          {t.import_batch_id
            ? <button type="button" className="dz-chip is-link" onClick={() => onFilter({ batch: t.import_batch_id ?? '' })} title={`只看批次 ${t.import_batch_id}`}>CSV 批次 #{t.import_batch_id.slice(-6)}</button>
            : <span className="dz-chip">手工录入</span>}
          <button type="button" className="dz-chip is-link dz-copy" onClick={() => void copyId(t.id)} aria-label={`复制交易 ID ${t.id}`}>
            ID {t.id.slice(0, 10)}…<Copy size={11} aria-hidden="true" /></button>
        </div>
        <div className="dz-actions">
          <button type="button" className="ix-btn ix-btn-sm" aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
            <Pencil size={13} aria-hidden="true" />{editing ? '收起快编' : '内联快编'}</button>
          <button type="button" className="ix-btn ix-btn-sm" onClick={() => onEdit(t.id)} aria-description="去录入页修改价格与成交腿">
            <ArrowLeftRight size={13} aria-hidden="true" />编辑<span className="dz-btn-note" aria-hidden="true">录入页 · 成交腿</span></button>
          <button type="button" className="ix-btn ix-btn-sm" onClick={() => onOpenDay(t)}><ArrowUpRight size={13} aria-hidden="true" />打开 {t.trading_day.slice(5)} 复盘</button>
          <button type="button" className={`ix-btn ix-btn-sm ix-btn-danger${armed ? ' is-armed' : ''}`} disabled={deleting} onClick={() => void remove()} onBlur={() => setArmed(false)}>
            {deleting ? <Loader2 size={13} className="ix-spin" aria-hidden="true" /> : <Trash2 size={13} aria-hidden="true" />}{armed ? '再次点击确认删除' : '删除'}</button>
        </div>
      </header>
      {(flash || error) && <p className={`dz-flash${error ? ' is-error' : ''}`} role="status">{error ?? flash}</p>}

      <div className={`dz-tiles${editing ? ' is-editing' : ''}`}>
        <section className="dz-tile dz-a" aria-labelledby={`${titleId}-a`}>
          <h3 id={`${titleId}-a`}>盈亏与 R 核算</h3>
          <p className={`dz-big ${toneClass(t.net_pnl)}`}>{t.closed_at ? fmtMoney(t.net_pnl, zen) : '持仓中'}</p>
          <p className="dz-formula">毛 <b className={toneClass(t.gross_pnl)}>{fmtMoney(t.gross_pnl, zen)}</b> − 费 <b>{fmtMoney(t.total_fees, zen, false)}</b> = 净 <b className={toneClass(t.net_pnl)}>{fmtMoney(t.net_pnl, zen)}</b></p>
          <dl className="dz-kv">
            <div><dt>实际 R</dt><dd className={toneClass(t.realized_r)}>{fmtR(t.realized_r)} <small className={t.realized_r === null && t.closed_at ? 'ix-warn-text' : ''}>{rMode}</small></dd></div>
            <div><dt>计划 R</dt><dd>{fmtR(t.planned_r)}</dd></div>
            <div><dt>1R 风险</dt><dd>{fmtMoney(t.initial_risk_1r, zen, false)}</dd></div>
            <div><dt>仓位</dt><dd>{qtyStory}</dd></div>
            <div><dt>合约乘数快照</dt><dd>× {fmtQty(t.multiplier_snapshot)}</dd></div>
            <div><dt>截图</dt><dd><Images size={12} aria-hidden="true" /> {t.attachment_count} 张</dd></div>
          </dl>
        </section>

        {!editing && <>
          <section className="dz-tile dz-b" aria-labelledby={`${titleId}-b`}>
            <h3 id={`${titleId}-b`}>价格标尺 · 浮亏浮盈</h3>
            <PriceRuler size="sm" direction={t.direction} zen={zen} showIssues={false}
              prices={{ entry: t.avg_entry_price, exit: t.avg_exit_price, stop: t.initial_stop_price, target: t.target_price, mae: t.mae_price, mfe: t.mfe_price }}
              r={{ exit: t.realized_r, target: t.planned_r }} />
            <table className="dz-prices">
              <caption className="ix-visually-hidden">六个价位与对应 R</caption>
              <tbody>
                <PriceRow label="止损" price={t.initial_stop_price} r={t.initial_stop_price ? '−1.00R' : '—'} zen={zen} tone="neg" />
                <PriceRow label="MAE 最大浮亏" price={t.mae_price} r={negR(t.mae_r)} zen={zen} />
                <PriceRow label="入场均价" price={t.avg_entry_price} r="0R" zen={zen} tone="ink" />
                <PriceRow label="出场均价" price={t.avg_exit_price} r={fmtR(t.realized_r)} zen={zen} rTone={toneClass(t.realized_r)} />
                <PriceRow label="MFE 最大浮盈" price={t.mfe_price} r={fmtR(t.mfe_r)} zen={zen} />
                <PriceRow label="目标" price={t.target_price} r={fmtR(t.planned_r)} zen={zen} tone="pos" />
              </tbody>
            </table>
            <dl className="dz-kv dz-times">
              <div><dt>开仓 ET</dt><dd>{etFull(t.opened_at)}</dd></div>
              <div><dt>平仓 ET</dt><dd>{t.closed_at ? etFull(t.closed_at) : '持仓中'}{crossDay && <span className="dz-chip is-warn">跨日</span>}</dd></div>
              <div><dt>持仓时长</dt><dd>{holdMinutes(t.opened_at, t.closed_at)}{hold && <button type="button" className="dz-chip is-link" onClick={() => onFilter({ hold })}>{holdLabel[hold] ?? hold}</button>}</dd></div>
              <div><dt>美东时段</dt><dd><button type="button" className="dz-chip is-link" onClick={() => onFilter({ session })}>{sessionName(session)}</button></dd></div>
            </dl>
          </section>

          <section className="dz-tile dz-c" aria-labelledby={`${titleId}-c`}>
            <h3 id={`${titleId}-c`}>盘面结构与全量标签</h3>
            <dl className="dz-kv dz-context">
              <div><dt>市场周期</dt><dd>{t.market_cycle
                ? <button type="button" className="dz-chip is-link" onClick={() => onFilter({ cycle: t.market_cycle })}>{t.market_cycle}</button>
                : <button type="button" className="dz-chip is-link is-muted" onClick={() => onFilter({ cycle: UNSET_FILTER })}>未填写</button>}</dd></div>
              <div><dt>Always-In</dt><dd>{t.always_in || <span className="ix-quiet">未填写</span>}</dd></div>
            </dl>
            <div className="dz-tags">
              <span className="dz-tags-label">Setup · {t.setup_tags.length}</span>
              {t.setup_tags.length ? t.setup_tags.map((s) => <button key={s} type="button" className="dz-tag" onClick={() => onFilter({ setup: s })} title={`只看 Setup：${s}`}>{s}</button>)
                : <span className="ix-quiet">未填写</span>}
            </div>
            <div className="dz-tags">
              <span className="dz-tags-label">错误 · {t.mistake_tags.length}</span>
              {t.mistake_tags.length ? t.mistake_tags.map((s) => <button key={s} type="button" className="dz-tag is-danger" onClick={() => onFilter({ mistake: s })} title={`只看错误：${s}`}>{s}</button>)
                : <span className="ix-quiet">无</span>}
            </div>
            {notes.checks.length > 0 && <div className="dz-tags">
              <span className="dz-tags-label">入场自检 · {notes.checks.filter((c) => c.done).length}/{notes.checks.length}</span>
              {notes.checks.map((c) => <span key={c.label} className={`dz-check${c.done ? ' is-done' : ''}`}>{c.done ? <Check size={11} aria-hidden="true" /> : <span className="dz-check-dot" aria-hidden="true" />}{c.label}<span className="ix-visually-hidden">{c.done ? '（已勾选）' : '（未勾选）'}</span></span>)}
            </div>}
          </section>
        </>}
      </div>

      {editing ? <QuickEdit trade={t} zen={zen} onCancel={() => setEditing(false)}
        onSaved={(updated) => { setTrade(updated); setEditing(false); setFlash('快编已保存，该行与顶部汇总已刷新'); onUpdated(updated); }} /> : <>
        {path.adds > 0 && <p className="dz-scale" role="note">
          <b>加仓拆算</b> 首仓 {path.firstQty} 手{path.firstGross !== null && <>毛利 <b className={toneClass(path.firstGross)}>{fmtMoney(path.firstGross, zen)}</b></>}；
          加仓 {path.adds} 次至 {path.maxQty} 手{path.addsGross !== null && <>，加仓部分毛利 <b className={toneClass(path.addsGross)}>{fmtMoney(path.addsGross, zen)}</b></>}。
          {path.addsGross !== null && sign(parseDec(path.addsGross) ?? { v: 0n, s: 0 }) < 0 && <span className="ix-warn-text"> 加仓拖累了结果，复盘时确认是否属于亏损加仓。</span>}
        </p>}

        <div className="dz-lower">
          <div className="dz-lower-main">
            {t.executions.length > 0 && <section className="dz-tile dz-tight" aria-labelledby={`${titleId}-legs`}>
              <h3 id={`${titleId}-legs`}>分批成交演变 · {t.executions.length} 条 <small>持仓 {['0', ...path.steps.map((s) => s.after)].join('→')}</small></h3>
              <div className="ix-table-wrap">
                <table className="ix-table ix-table-dense">
                  <thead><tr><th scope="col">#</th><th scope="col">成交时间 ET</th><th scope="col">动作</th><th scope="col" className="ix-num">手数</th>
                    <th scope="col" className="ix-num">价格</th><th scope="col" className="ix-num">手续费</th><th scope="col">持仓</th><th scope="col">备注</th></tr></thead>
                  <tbody>{t.executions.map((e) => {
                    const step = path.steps.find((s) => s.id === e.id);
                    return <tr key={e.id}>
                      <td className="ix-muted">{e.sort_order + 1}</td><td>{etFull(e.executed_at)}</td>
                      <td><span className={`ix-pill ${e.action === 'BUY' ? 'ix-dir-long' : 'ix-dir-short'}`}>{e.action}</span></td>
                      <td className="ix-num">{fmtQty(e.qty)}</td><td className="ix-num">{fmtPrice(e.price, zen)}</td><td className="ix-num">{fmtMoney(e.fee, zen, false)}</td>
                      <td><span className={`dz-step${step?.opening ? ' is-add' : ' is-cut'}`}>{step ? `${step.before}→${step.after}` : '—'}</span></td>
                      <td className="ix-muted dz-wrap">{e.leg_note || '—'}</td></tr>;
                  })}</tbody>
                </table>
              </div>
            </section>}
            <section className="dz-tile dz-tight" aria-labelledby={`${titleId}-notes`}>
              <h3 id={`${titleId}-notes`}>复盘笔记</h3>
              {notes.notes ? <div className="ix-md"><Markdown source={notes.notes} onImage={(src, alt) => setNoteImage({ src, alt })} /></div>
                : <p className="ix-quiet">还没有复盘笔记，点「内联快编」直接补写。</p>}
            </section>
          </div>
          <section className="dz-tile dz-tight dz-media" aria-labelledby={`${titleId}-media`}>
            <h3 id={`${titleId}-media`}>多图胶片 · {t.attachments.length} 张</h3>
            {t.attachments.length > 0 ? <AttachmentStrip attachments={t.attachments} title={`${t.symbol} ${t.trading_day} 截图`} />
              : <p className="ix-quiet dz-media-empty">暂无截图。点「内联快编」可粘贴或拖入多张 K 线图。</p>}
          </section>
        </div>
      </>}
      <AttachmentLightbox items={noteImage ? [noteImage] : []} index={noteImage ? 0 : null} onIndexChange={() => undefined} onClose={() => setNoteImage(null)} title="笔记插图" />
    </article>
  );
}

function PriceRow({ label, price, r, zen, tone, rTone }: { label: string; price: Decimal | null; r: string; zen: boolean; tone?: 'neg' | 'pos' | 'ink'; rTone?: string }) {
  return <tr className={tone ? `is-${tone}` : undefined}><th scope="row">{label}</th><td className="ix-num">{fmtPrice(price, zen)}</td><td className={`ix-num ${rTone ?? ''}`}>{price ? r : '—'}</td></tr>;
}
