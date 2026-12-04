import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { CandlestickChart, CloudDownload, FileUp, Gauge, Loader2, Settings2, X } from 'lucide-react';
import { AsciiStandby } from '../ascii/AsciiStandby';
import { api } from '../../contracts/api';
import type { ExcursionBackfillRequest, ExcursionBackfillResult, KlineInterval, KlineSeriesResponse, TradeDetail } from '../../contracts/types';
import { errorText } from '../../features/statistics/shared/hooks';
import { Modal } from '../../features/stocks/ui';
import {
  CSV_TIME_ZONES, KLINE_INTERVALS, backfillSummary, buildMarkers, buildPriceLines, candleData, createReadGuard, csvProblem, defaultInterval, emaData,
  focusRange, legendFor, pricePrecision, replayQuery, replayWindow, tradeSymbols, tradesForSymbol, volumeData,
} from './klineReplayModel';
import type { OverlayLine, ReplayScope } from './klineReplayModel';
import './klineReplay.css';

// The chart engine (lightweight-charts) loads with the first replay card.
const KlineReplayHost = lazy(() => import('./KlineReplayHost'));

export interface KlineReplayCardProps {
  /** The day's trades (day view) or the one trade being reviewed. */
  trades: readonly TradeDetail[];
  zen: boolean;
  workbookId?: string;
  tradingDay?: string;
  /** Single-trade mode: the symbol is locked and the window comes from the trade. */
  tradeId?: string;
  /** Day view: the trade to focus (switches symbol, draws its levels and zooms to it). */
  focusTradeId?: string | null;
  compact?: boolean;
  /** Extra horizontal levels (pending orders, plan levels) drawn on top of the trade's own lines. */
  overlayLines?: readonly OverlayLine[];
  title?: string;
  className?: string;
  onExcursionsUpdated?: (result: ExcursionBackfillResult) => void;
  'data-testid'?: string;
}

type Busy = 'fetch' | 'backfill' | 'import' | null;
interface Flash { tone: 'ok' | 'info' | 'error'; text: string }
const INTERVAL_LABEL: Record<KlineInterval, string> = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d' };
const NO_OVERLAYS: readonly OverlayLine[] = [];

/**
 * Interactive K-line trade replay: candles, volume, optional EMA20, buy/sell arrows per fill and the focused
 * trade's entry / exit / stop / target / MAE / MFE levels. Reads only the local K-line cache on open; public
 * fetch, CSV import and MAE/MFE backfill are explicit actions. Zen mode never shows an absolute price.
 */
export function KlineReplayCard(props: KlineReplayCardProps) {
  const { trades, zen, workbookId, tradingDay, tradeId, focusTradeId = null, compact = false, overlayLines = NO_OVERLAYS, onExcursionsUpdated } = props;
  const single = Boolean(tradeId);
  const symbols = useMemo(() => tradeSymbols(trades), [trades]);
  const [symbol, setSymbol] = useState(() => trades.find((t) => t.id === (tradeId ?? focusTradeId))?.symbol ?? symbols[0] ?? '');
  const [interval, setIntervalValue] = useState<KlineInterval>(() => defaultInterval(trades));
  const [showEma, setShowEma] = useState(true);
  const [focusId, setFocusId] = useState<string | null>(tradeId ?? focusTradeId);
  const [series, setSeries] = useState<KlineSeriesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState<Busy>(null);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [providerOpen, setProviderOpen] = useState(false);
  const [providerSymbol, setProviderSymbol] = useState('');
  const [csvOpen, setCsvOpen] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // Keep the symbol valid when the day's trades change.
  useEffect(() => {
    if (single) return;
    if (!symbols.includes(symbol) && symbols[0]) setSymbol(symbols[0]);
  }, [single, symbols, symbol]);

  // Follow the parent's focus (the day view's timeline); a transient null does not clear the card's own focus.
  useEffect(() => {
    if (single || !focusTradeId) return;
    const trade = trades.find((t) => t.id === focusTradeId);
    if (!trade) return;
    setFocusId(focusTradeId);
    setSymbol(trade.symbol);
  }, [single, focusTradeId, trades]);

  const symbolTrades = useMemo(() => (single ? [...trades] : tradesForSymbol(trades, symbol)), [single, trades, symbol]);
  const scope = useMemo<ReplayScope>(() => ({
    symbol, interval, tradeId: tradeId ?? null, tradingDay: tradingDay ?? null, trades: symbolTrades,
  }), [symbol, interval, tradeId, tradingDay, symbolTrades]);
  const query = useMemo(() => replayQuery(scope), [scope]);
  // Parent refreshes hand over new trade objects; only a different window/symbol/interval re-reads the cache.
  const queryKey = JSON.stringify(query);
  const queryRef = useRef(query);
  queryRef.current = query;
  const [seriesKey, setSeriesKey] = useState<string | null>(null);

  useEffect(() => {
    if (!queryRef.current.symbol && !queryRef.current.trade_id) { setLoading(false); return; }
    const controller = new AbortController();
    const key = queryKey;
    setLoading(true); setLoadError(null);
    api.getKlines(queryRef.current, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setSeries(result); setSeriesKey(key); setLoading(false);
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      setLoadError(errorText(error)); setLoading(false);
    });
    return () => controller.abort();
  }, [queryKey, reload]);

  // A series read for another symbol / interval is never painted under the current controls.
  const current = series && seriesKey === queryKey ? series : null;
  const bars = useMemo(() => current?.bars ?? [], [current]);
  const candles = useMemo(() => candleData(bars), [bars]);
  const volume = useMemo(() => volumeData(bars), [bars]);
  const ema = useMemo(() => (showEma && current ? emaData(current.ema20) : null), [showEma, current]);
  const places = useMemo(() => pricePrecision(bars), [bars]);
  const barTimes = useMemo(() => candles.map((c) => c.time), [candles]);
  const markers = useMemo(() => buildMarkers(symbolTrades, interval, barTimes, single ? null : focusId), [symbolTrades, interval, barTimes, single, focusId]);
  const focusTrade = symbolTrades.find((t) => t.id === focusId) ?? null;
  const lines = useMemo(() => buildPriceLines(focusTrade, overlayLines), [focusTrade, overlayLines]);
  const focusKey = focusTrade ? `${focusTrade.id}:${interval}:${seriesKey ?? ''}` : null;
  const focus = useMemo(() => {
    if (!focusTrade || !focusKey) return null;
    const range = focusRange(focusTrade, interval);
    return range ? { key: focusKey, ...range } : null;
  }, [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const legend = useMemo(() => legendFor(bars, current?.ema20 ?? [], hover, interval, zen, places), [bars, current, hover, interval, zen, places]);
  const pickTrade = useCallback((id: string) => { if (!single) setFocusId(id); }, [single]);

  async function fetchPublic() {
    if (busy || (!symbol && !tradeId)) return;
    setBusy('fetch'); setFlash(null);
    try {
      const provider = providerSymbol.trim();
      const result = await api.fetchKlines({ symbol, interval, ...replayWindow(scope), ...(provider ? { provider_symbol: provider } : {}) });
      if (!alive.current) return;
      const kept = result.kept_csv > 0 ? `，保留本地 CSV ${result.kept_csv} 根` : '';
      setFlash(result.fetched > 0
        ? { tone: 'ok', text: `已从 ${result.provider_symbol || '公开源'} 拉取 ${result.fetched} 根 ${result.interval} K 线（新增 ${result.inserted}，更新 ${result.updated}${kept}）。${result.notice ?? ''}` }
        : { tone: 'info', text: result.notice || '公开源没有返回该时段的 K 线。' });
      setReload((v) => v + 1);
    } catch (error) {
      if (alive.current) setFlash({ tone: 'error', text: `拉取公开 K 线失败：${errorText(error)}` });
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  const backfillInput = backfillRequest(tradeId, workbookId, tradingDay);

  async function backfill() {
    if (busy || !backfillInput) return;
    setBusy('backfill'); setFlash(null);
    try {
      const result = await api.backfillExcursions(backfillInput);
      if (!alive.current) return;
      setFlash(backfillSummary(result));
      // auto_fetch_public may have filled the cache for this window; the parent re-reads the trades.
      setReload((v) => v + 1);
      onExcursionsUpdated?.(result);
    } catch (error) {
      if (alive.current) setFlash({ tone: 'error', text: `回填 MAE/MFE 失败：${errorText(error)}` });
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  function imported(text: string, importedSymbol: string, importedInterval: KlineInterval) {
    setCsvOpen(false);
    setFlash({ tone: 'ok', text });
    if (importedInterval !== interval) setIntervalValue(importedInterval);
    if (!single && symbols.includes(importedSymbol)) setSymbol(importedSymbol);
    setReload((v) => v + 1);
  }

  const empty = !loading && !loadError && candles.length === 0;
  const notice = current?.fetch_notice;
  const testId = props['data-testid'];
  const canAct = Boolean(symbol || tradeId);
  const actions = <div className="kr-bar-group" role="group" aria-label="K 线数据操作">
    <button type="button" className="kr-btn" data-testid="kline-fetch-btn" disabled={busy !== null || !canAct} onClick={() => void fetchPublic()}
      title="按当前品种、周期与时段从公开源（Yahoo）拉取 K 线写入本地缓存">
      {busy === 'fetch' ? <Loader2 size={14} className="kr-spin" aria-hidden="true" /> : <CloudDownload size={14} aria-hidden="true" />}拉取公开K线
    </button>
    <button type="button" className="kr-btn" data-testid="kline-import-open-btn" disabled={busy !== null || !canAct} onClick={() => setCsvOpen(true)}
      title="导入 TradingView / MT5 / NinjaTrader / 通用 OHLCV CSV；本地 CSV 不会被公开源覆盖">
      <FileUp size={14} aria-hidden="true" />导入CSV
    </button>
    {backfillInput && <button type="button" className="kr-btn is-primary" data-testid="kline-backfill-btn" disabled={busy !== null} onClick={() => void backfill()}
      title="按持仓时间窗内最细周期 K 线精算并回填缺失的 MAE / MFE（必要时自动拉取公开行情）">
      {busy === 'backfill' ? <Loader2 size={14} className="kr-spin" aria-hidden="true" /> : <Gauge size={14} aria-hidden="true" />}回填 MAE/MFE
    </button>}
  </div>;

  return (
    <section className={`kr-card hero-scope${compact ? ' is-compact' : ''}${props.className ? ` ${props.className}` : ''}`} data-testid={testId}
      aria-label={props.title ?? 'K 线成交回放'} aria-busy={loading || busy !== null || undefined}>
      <header className="kr-head">
        <h3 className="kr-title"><CandlestickChart size={16} aria-hidden="true" />{props.title ?? 'K 线成交回放'}
          <small>{current?.symbol || symbol}{current?.provider_symbol ? ` · ${current.provider_symbol}` : ''}</small></h3>
        <div className="kr-bar">
          {!single && symbols.length > 1 && <div className="kr-seg is-symbols" role="group" aria-label="品种" data-testid="kline-symbol-group">
            {symbols.map((s) => <button key={s} type="button" aria-pressed={s === symbol} onClick={() => { setSymbol(s); setFocusId(null); }}>{s}</button>)}
          </div>}
          <div className="kr-seg" role="group" aria-label="K 线周期" data-testid="kline-interval-group">
            {KLINE_INTERVALS.map((value) => <button key={value} type="button" aria-pressed={value === interval} onClick={() => setIntervalValue(value)}>{INTERVAL_LABEL[value]}</button>)}
          </div>
          <button type="button" className="kr-chip" aria-pressed={showEma} data-testid="kline-ema-toggle" onClick={() => setShowEma((v) => !v)}>
            <span className="kr-dot" aria-hidden="true" />EMA20
          </button>
        </div>
      </header>

      <div className="kr-bar">
        {actions}
        <span className="kr-spacer" />
        {providerOpen
          ? <label className="kr-provider">行情源代码
            <input value={providerSymbol} onChange={(event) => setProviderSymbol(event.target.value)} placeholder="如 MES=F" data-testid="kline-provider-input"
              aria-description="可选：覆盖默认的公开源代码映射，留空使用内置映射" />
            <button type="button" className="kr-chip" aria-label="收起行情源代码" onClick={() => setProviderOpen(false)}><X size={12} aria-hidden="true" /></button>
          </label>
          : <button type="button" className="kr-chip" onClick={() => setProviderOpen(true)} title="自定义公开行情源代码（可选）">
            <Settings2 size={12} aria-hidden="true" />行情源
          </button>}
      </div>

      {!single && symbolTrades.length > 1 && <fieldset className="kr-focus" data-testid="kline-focus-group">
        <legend className="kr-focus-legend">聚焦</legend>
        <button type="button" aria-pressed={focusId === null || !focusTrade} onClick={() => setFocusId(null)}>全部当日成交</button>
        {symbolTrades.map((trade, index) => <button key={trade.id} type="button" aria-pressed={trade.id === focusTrade?.id}
          className={trade.direction === 'LONG' ? 'is-long' : 'is-short'} onClick={() => setFocusId(trade.id)}
          title={`第 ${index + 1} 笔 · ${trade.direction === 'LONG' ? '做多' : '做空'}`}>#{index + 1}</button>)}
      </fieldset>}

      <div className="kr-legend" aria-live="off" data-testid="kline-legend">
        {legend ? <>
          <span>{legend.time}</span>
          <span>O <b>{legend.open}</b></span><span>H <b>{legend.high}</b></span><span>L <b>{legend.low}</b></span><span>C <b>{legend.close}</b></span>
          {legend.change && <b className={legend.up ? 'is-up' : 'is-down'}>{legend.change}</b>}
          {legend.volume && <span>Vol <b>{legend.volume}</b></span>}
          {showEma && legend.ema && <span className="kr-ema">EMA20 <b className="kr-ema">{legend.ema}</b></span>}
          {legend.source === 'CSV' && <span className="kr-src">CSV</span>}
        </> : <span>{loading ? '正在读取本地 K 线…' : '悬停 K 线查看 O / H / L / C'}</span>}
      </div>

      <div className="kr-stage">
        {candles.length > 0 && <Suspense fallback={<div className="kr-loading" role="status"><Loader2 size={18} className="kr-spin" aria-hidden="true" />图表引擎加载中…</div>}>
          <KlineReplayHost candles={candles} volume={volume} ema={ema} markers={markers} lines={lines} interval={interval} places={places} zen={zen}
            focus={focus} label={`${current?.symbol || symbol} ${interval} K 线与成交标记`} onHover={setHover} onPickTrade={pickTrade} />
        </Suspense>}
        {loading && candles.length === 0 && <div className="kr-loading" role="status"><Loader2 size={18} className="kr-spin" aria-hidden="true" />正在读取本地 K 线…</div>}
        {loadError && candles.length === 0 && <div className="kr-empty" role="alert"><strong>读取 K 线失败</strong><p>{loadError}</p>
          <button type="button" className="kr-btn" onClick={() => setReload((v) => v + 1)}>重试</button></div>}
        {empty && <div className="kr-empty" data-testid="kline-empty">
          {!compact && <AsciiStandby decorative caption="ASCII · LOCAL K-LINE CACHE EMPTY" seed={5} slots={12} height={7} />}
          <strong>本地暂无 {symbol} {interval} K 线</strong>
          <p>K 线只在你点击后才会拉取或导入，打开页面不会联网等待。可一键拉取公开行情（Yahoo），或导入本地 OHLCV CSV（TradingView / MT5 / NinjaTrader）。</p>
          {notice && <p className="kr-empty-notice">{notice}</p>}
          <div className="kr-bar">
            <button type="button" className="kr-btn is-primary" disabled={busy !== null || !canAct} onClick={() => void fetchPublic()}>
              {busy === 'fetch' ? <Loader2 size={14} className="kr-spin" aria-hidden="true" /> : <CloudDownload size={14} aria-hidden="true" />}拉取公开行情（Yahoo）
            </button>
            <button type="button" className="kr-btn" disabled={busy !== null || !canAct} onClick={() => setCsvOpen(true)}><FileUp size={14} aria-hidden="true" />导入本地 OHLCV CSV</button>
          </div>
        </div>}
      </div>

      {flash && <div className={`kr-notice is-${flash.tone}`} role={flash.tone === 'error' ? 'alert' : 'status'} data-testid="kline-flash">
        <span>{flash.text}</span>
        <button type="button" aria-label="关闭提示" onClick={() => setFlash(null)}><X size={13} aria-hidden="true" /></button>
      </div>}
      {notice && candles.length > 0 && <p className="kr-foot">{notice}</p>}
      {!compact && <p className="kr-foot"><span>美东时间 · 双击图表复位 · 点击成交箭头聚焦该笔</span>{zen && <span>隐私模式：价格、刻度与价位线标签已隐藏</span>}</p>}

      <CsvImportDialog open={csvOpen} zen={zen} symbol={current?.symbol || symbol} interval={interval} onClose={() => setCsvOpen(false)} onImported={imported} />
    </section>
  );
}

function backfillRequest(tradeId: string | undefined, workbookId: string | undefined, tradingDay: string | undefined): ExcursionBackfillRequest | null {
  if (tradeId) return { trade_id: tradeId, auto_fetch_public: true };
  if (workbookId && tradingDay) return { workbook_id: workbookId, trading_day: tradingDay, auto_fetch_public: true };
  return null;
}

interface CsvDialogProps {
  open: boolean; zen: boolean; symbol: string; interval: KlineInterval;
  onClose: () => void;
  onImported: (text: string, symbol: string, interval: KlineInterval) => void;
}

/** Native modal: drop / pick / paste an OHLCV CSV, choose symbol, interval and the file's time zone. */
export function CsvImportDialog({ open, zen, symbol, interval, onClose, onImported }: CsvDialogProps) {
  const [csv, setCsv] = useState('');
  const [filename, setFilename] = useState('');
  const [target, setTarget] = useState(symbol);
  const [bucket, setBucket] = useState<KlineInterval>(interval);
  const [zone, setZone] = useState<string>(CSV_TIME_ZONES[0]);
  const [overwrite, setOverwrite] = useState(false);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const zenRef = useRef(zen);
  zenRef.current = zen;
  const readGuard = useRef(createReadGuard());

  // Never retain unsent plaintext OHLC drafts or allow stale file-read promises across close or Zen transitions.
  useEffect(() => {
    if (!open || zen) {
      readGuard.current.invalidate();
      setCsv(''); setFilename(''); setError(null); setOver(false);
      return;
    }
    setTarget(symbol); setBucket(interval); setError(null);
  }, [open, zen, symbol, interval]);

  async function readFile(picked: File | undefined) {
    if (!picked || zenRef.current || !openRef.current) return;
    const token = readGuard.current.next();
    setError(null);
    try {
      const text = await picked.text();
      if (!readGuard.current.isCurrent(token) || !openRef.current || zenRef.current) return;
      setCsv(text); setFilename(picked.name);
    } catch (e) {
      if (readGuard.current.isCurrent(token) && openRef.current && !zenRef.current) setError(`读取文件失败：${errorText(e)}`);
    }
  }
  function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault(); setOver(false);
    if (!zen) void readFile(event.dataTransfer.files[0]);
  }

  async function submit() {
    if (zen) return;
    const problem = csvProblem(csv) ?? (target.trim() ? null : '请填写品种代码。');
    if (problem) { setError(problem); return; }
    setBusy(true); setError(null);
    try {
      readGuard.current.invalidate();
      const result = await api.importKlinesCSV({
        symbol: target.trim(), interval: bucket, csv, date_time_zone: zone,
        overwrite_csv: overwrite,
        ...(filename ? { filename } : {}),
      });
      setCsv(''); setFilename('');
      onImported(`已导入 ${result.symbol} ${result.interval} K 线 ${result.parsed} 行（新增 ${result.inserted}，更新 ${result.updated}，跳过 ${result.skipped}）。`, result.symbol, result.interval);
    } catch (e) {
      setError(`导入失败：${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return <Modal open={open} size="lg" title="导入本地 OHLCV CSV" subtitle="支持 TradingView、MT5、NinjaTrader 与通用表头；单文件上限 16 MiB / 200,000 行。" onClose={onClose}>
    {zen
      ? <div className="kr-dialog-body" data-testid="kline-csv-zen-locked">
        <div className="kr-notice is-info" role="status">
          <span>隐私脱敏模式下已隐藏并锁定原始价格 CSV 编辑框，防止明文价位暴露；请先关闭右上角隐私模式后再导入。</span>
        </div>
        <footer className="kr-dialog-foot">
          <button type="button" className="kr-btn" onClick={onClose}>关闭</button>
        </footer>
      </div>
      : <div className="kr-dialog-body">
        <div className="kr-form-row">
          <label className="kr-field">品种代码<input value={target} onChange={(event) => setTarget(event.target.value)} data-testid="kline-csv-symbol" /></label>
          <label className="kr-field">K 线周期<select value={bucket} onChange={(event) => setBucket(event.target.value as KlineInterval)} data-testid="kline-csv-interval">
            {KLINE_INTERVALS.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
          <label className="kr-field">无偏移时间按时区解析<select value={zone} onChange={(event) => setZone(event.target.value)} data-testid="kline-csv-timezone">
            {CSV_TIME_ZONES.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
        </div>
        <button type="button" className={`kr-drop${over ? ' is-over' : ''}`} onClick={() => file.current?.click()}
          onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
          <FileUp size={18} aria-hidden="true" />{filename ? `已载入 ${filename}` : '拖入 CSV 文件，或点击选择；也可以直接粘贴到下方文本框'}
        </button>
        <input ref={file} type="file" accept=".csv,.txt,text/csv,text/plain" hidden onChange={(event) => { void readFile(event.target.files?.[0]); event.target.value = ''; }} />
        <textarea className="kr-csv" value={csv} onChange={(event) => { readGuard.current.invalidate(); setCsv(event.target.value); setFilename(''); }} spellCheck={false}
          placeholder={'time,open,high,low,close,volume\n2026-12-03 09:30,6012.25,6014.00,6011.50,6013.75,1820'} aria-label="CSV 文本" data-testid="kline-csv-textarea" />
        <label className="kr-check"><input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />覆盖已导入的同时间戳 CSV K 线</label>
        {error && <div className="kr-notice is-error" role="alert"><span>{error}</span></div>}
        <footer className="kr-dialog-foot">
          <button type="button" className="kr-btn" onClick={onClose}>取消</button>
          <button type="button" className="kr-btn is-primary" disabled={busy} onClick={() => void submit()} data-testid="kline-csv-submit">
            {busy ? <Loader2 size={14} className="kr-spin" aria-hidden="true" /> : <FileUp size={14} aria-hidden="true" />}导入
          </button>
        </footer>
      </div>}
  </Modal>;
}
