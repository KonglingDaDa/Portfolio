import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { api } from '../../contracts/api';
import type { AgentContextPreview, AgentRunDetail, AgentSubmitMode, KlineSeriesResponse } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { CsvImportDialog } from '../../components/charts/KlineReplayCard';
import { nearestLevel } from '../../components/charts/klineReplayModel';
import { setAgentEntryDraft } from '../statistics/shared/handoff';
import { errorText, useDebounced } from '../statistics/shared/hooks';
import { DIRECTION_LABEL, MARKET_STATE_LABEL, isRunning } from './agentLabels';
import { cacheSeries, entryDraftFrom, flowSteps, planDirection, planLevels, runSeries, submitModel } from './agentModel';
import { cancelRun, getAgentEntry, sendFollowup, setPageRun, startRun, useAgentEntry, usePageRunId, watchRun, forgetRun } from './agentStore';
import type { LiveText } from './agentStore';
import { AgentChart } from './AgentChart';
import { AgentToolbar } from './AgentToolbar';
import type { ToolbarValue } from './AgentToolbar';
import { countdownAnchor, clockSkewMs } from './barCloseWait';
import { DebugTab } from './DebugTab';
import { DecisionFlowCanvas } from './DecisionFlowCanvas';
import { DecisionTab } from './DecisionTab';
import { DEMO_MS, demoFrame } from './demoReplay';
import { HistoryTab } from './HistoryTab';
import { agentPrice, maskPrices } from './privacy';
import { StreamTab } from './StreamTab';
import { TreeTab } from './TreeTab';
import { useCloseWait } from './useCloseWait';
import './agent.css';

type Tab = 'stream' | 'decision' | 'tree' | 'viz' | 'history' | 'debug';
const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'stream', label: '实时流 & 对话' }, { id: 'decision', label: '决策卡片' }, { id: 'tree', label: '二元决策树' },
  { id: 'viz', label: '分支动画推演' }, { id: 'history', label: '历史回放' }, { id: 'debug', label: '原始与调试' },
];
const NO_TRACE: never[] = [];
const EMPTY_LIVE: LiveText = { stage1Thinking: '', stage1Content: '', stage2Thinking: '', stage2Content: '' };

/** Toolbar choices outlive a page switch (module state); 持续跟踪 never does: every mount starts with it off. */
let savedToolbar: Omit<ToolbarValue, 'follow'> = { source: 'PUBLIC', symbol: '', interval: '5m', barCount: 100, stance: 'BALANCED', waitClose: false };

export function AgentPage() {
  const { prefs, workbookId, navigate } = useAppShell();
  const zen = prefs.zen_mode;
  const [tb, setTb] = useState<ToolbarValue>(() => ({ ...savedToolbar, follow: false }));
  const patchTb = useCallback((patch: Partial<ToolbarValue>) => setTb((v) => ({ ...v, ...patch })), []);
  useEffect(() => { const { follow: _follow, ...rest } = tb; savedToolbar = rest; }, [tb]);
  const [tab, setTab] = useState<Tab>('stream');
  const [symbols, setSymbols] = useState<{ symbol: string; primary: boolean; name: string }[]>([]);
  const [preview, setPreview] = useState<AgentContextPreview | null>(null);
  const [skew, setSkew] = useState(0);
  const [cache, setCache] = useState<KlineSeriesResponse | null>(null);
  const [loadingCache, setLoadingCache] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [csvOpen, setCsvOpen] = useState(false);
  const [historyRev, setHistoryRev] = useState(0);
  const [demo, setDemo] = useState<{ detail: AgentRunDetail; started: number } | null>(null);
  const [demoNow, setDemoNow] = useState(0);
  const [reload, setReload] = useState(0);
  const runId = usePageRunId();
  const entry = useAgentEntry(runId);
  const liveDetail = entry?.detail ?? null;
  const running = isRunning(entry?.state ?? liveDetail?.state);
  const symbol = useDebounced(tb.symbol, 350);

  // Instruments, with the playbook's primary symbols pinned first; the first one becomes the default symbol.
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([api.listInstruments(controller.signal), api.getTradingPlaybook(controller.signal).catch(() => null)]).then(([list, playbook]) => {
      if (controller.signal.aborted) return;
      const primary = new Set((playbook?.enabled ? playbook.primary_symbols : []).map((s) => s.toUpperCase()));
      const rows = list.filter((i) => i.is_active).map((i) => ({ symbol: i.symbol, name: i.name, primary: primary.has(i.symbol) }));
      for (const s of primary) if (!rows.some((r) => r.symbol === s)) rows.push({ symbol: s, name: s, primary: true });
      rows.sort((a, b) => Number(b.primary) - Number(a.primary));
      setSymbols(rows);
      setTb((v) => (v.symbol ? v : { ...v, symbol: rows[0]?.symbol ?? 'MES' }));
    }, (e: unknown) => { if (!controller.signal.aborted) setError(`读取品种表失败：${errorText(e)}`); });
    return () => controller.abort();
  }, []);

  const previewQuery = useMemo(() => ({
    symbol, interval: tb.interval, data_source: tb.source, bar_count: tb.barCount, ...(workbookId ? { workbook_id: workbookId } : {}),
  }), [symbol, tb.interval, tb.source, tb.barCount, workbookId]);

  // Context preview (closed bars, forming bar, incremental anchor) and the cached bars for the pre-run canvas.
  useEffect(() => {
    if (!symbol) return;
    const controller = new AbortController();
    setLoadingCache(true);
    api.getAgentContextPreview(previewQuery, controller.signal).then((p) => {
      if (controller.signal.aborted) return;
      setPreview(p); setSkew(clockSkewMs(p.server_now_ms, Date.now())); setError(null);
    }, (e: unknown) => { if (!controller.signal.aborted) { setPreview(null); setError(`读取盘面上下文失败：${errorText(e)}`); } });
    api.getKlines({ symbol, interval: tb.interval, auto_fetch: false }, controller.signal).then((k) => {
      if (!controller.signal.aborted) { setCache(k); setLoadingCache(false); }
    }, () => { if (!controller.signal.aborted) { setCache(null); setLoadingCache(false); } });
    return () => controller.abort();
  }, [previewQuery, symbol, tb.interval, reload, entry?.state]);

  // Re-attach to the page run after a reload of the module (no-op when the store already tracks it).
  useEffect(() => { if (runId && !getAgentEntry(runId)?.detail) void watchRun(runId); }, [runId]);

  // Demo replay ticker: 10 fps is plenty for re-streamed text; the tree animation follows the same progress.
  useEffect(() => {
    if (!demo) return;
    const id = window.setInterval(() => setDemoNow(performance.now()), 100);
    return () => window.clearInterval(id);
  }, [demo]);

  // A stored run is shown while it runs or while the toolbar still points at its symbol / interval.
  const sameScope = (d: AgentRunDetail | null) => Boolean(d && d.symbol === tb.symbol && d.interval === tb.interval);
  const shown = demo?.detail ?? (liveDetail && (running || sameScope(liveDetail)) ? liveDetail : null);
  const trace = useMemo(() => ({
    gates: shown?.stage1?.gate_trace ?? NO_TRACE, strategy: shown?.stage2?.decision_trace ?? NO_TRACE,
    terminal: shown?.stage2?.terminal ?? null, short: Boolean(shown?.gate_short_circuited || shown?.stage2?.gate_short_circuited),
  }), [shown]);
  const treeTotal = trace.gates.length + trace.strategy.length + (trace.terminal ? 1 : 0);
  const frame = demo ? demoFrame(demo.detail, demoNow - demo.started, treeTotal) : null;
  const live = frame?.live ?? (shown && entry && !demo ? entry.live : EMPTY_LIVE);
  const series = useMemo(() => (shown ? runSeries(shown)
    : cacheSeries(cache?.bars ?? [], cache?.ema20 ?? [], preview?.latest_closed_open_time ?? null, tb.barCount)),
  [shown, cache, preview?.latest_closed_open_time, tb.barCount]);
  const plan = useMemo(() => (shown && (!frame || frame.showPlan) ? planLevels(shown) : null), [shown, frame?.showPlan]); // eslint-disable-line react-hooks/exhaustive-deps
  const direction = plan ? planDirection(shown) : null;
  const lastClose = Number(series.bars.filter((_, i) => series.seq[i]?.closed).at(-1)?.close ?? NaN);
  const reference = Number.isFinite(lastClose) ? lastClose : null;
  const submit = submitModel(preview);
  const draft = demo ? null : entryDraftFrom(shown, zen);

  /* ---------------------------------------------------------------- actions */

  const pendingMode = useRef<AgentSubmitMode>('AUTO');
  const launch = useCallback(async (mode: AgentSubmitMode) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      await startRun({ symbol: tb.symbol, interval: tb.interval, data_source: tb.source, bar_count: tb.barCount, stance: tb.stance,
        submit_mode: mode, ...(workbookId ? { workbook_id: workbookId } : {}) });
      setDemo(null); setTab('stream'); setHistoryRev((v) => v + 1);
    } catch (e) {
      setError(`提交分析失败：${errorText(e)}`);
      setTb((v) => ({ ...v, follow: false }));
    } finally { setBusy(false); }
  }, [tb.symbol, tb.interval, tb.source, tb.barCount, tb.stance, workbookId]);
  const launchRef = useRef(launch);
  launchRef.current = launch;

  const wait = useCloseWait({
    anchor: countdownAnchor(preview?.forming_bar_open_time, preview?.latest_closed_open_time, tb.interval), interval: tb.interval, skewMs: skew,
    latestClosed: preview?.latest_closed_open_time ?? null,
    poll: async () => {
      const p = await api.getAgentContextPreview({ ...previewQuery, refresh: tb.source === 'PUBLIC' });
      setPreview(p);
      return p.latest_closed_open_time;
    },
    onClosed: () => { setReload((v) => v + 1); void launchRef.current(pendingMode.current); },
    onFail: (message) => { setError(message); setTb((v) => ({ ...v, follow: false })); },
  });

  function onSubmit(forceFull: boolean) {
    const mode = forceFull ? 'FULL' : submit.mode;
    if (tb.waitClose || tb.follow) { pendingMode.current = mode; wait.arm(); return; }
    void launch(mode);
  }
  async function onCancel() {
    if (wait.waiting !== null && !running) { wait.cancel(); setTb((v) => ({ ...v, follow: false })); return; }
    if (!runId) return;
    setBusy(true);
    try { await cancelRun(runId); setTb((v) => ({ ...v, follow: false })); } catch (e) { setError(`取消失败：${errorText(e)}`); } finally { setBusy(false); }
  }

  // 持续跟踪: when the page run finishes successfully, arm the next wait-for-close (incremental when possible).
  const prevState = useRef(entry?.state ?? null);
  const armWait = wait.arm;
  useEffect(() => {
    const before = prevState.current;
    prevState.current = entry?.state ?? null;
    if (!tb.follow || !isRunning(before) || entry?.state !== 'DONE') return;
    pendingMode.current = 'AUTO';
    armWait();
  }, [entry?.state, tb.follow, armWait]);

  async function refreshMarket() {
    if (!tb.symbol) return;
    setRefreshing(true); setError(null);
    try {
      if (tb.source === 'PUBLIC') {
        const r = await api.fetchKlines({ symbol: tb.symbol, interval: tb.interval });
        setNotice(r.fetched > 0 ? `已拉取 ${r.fetched} 根 ${r.interval} K 线（新增 ${r.inserted}）。${r.notice ?? ''}` : r.notice || '公开源没有返回新的 K 线。');
      }
      setDemo(null);
      if (shown && !running) setPageRun(null);
      setReload((v) => v + 1);
    } catch (e) { setError(`刷新行情失败：${errorText(e)}`); } finally { setRefreshing(false); }
  }

  function prefill() {
    if (!draft) return;
    setAgentEntryDraft(draft);
    navigate('entry', workbookId ? { workbookId } : undefined);
  }

  async function load(id: string) {
    setDemo(null); setError(null);
    await watchRun(id);
    const d = getAgentEntry(id)?.detail;
    if (d) setTb((v) => ({ ...v, symbol: d.symbol, interval: d.interval, source: d.data_source, stance: d.stance }));
    setPageRun(id); setTab('decision');
  }
  async function startDemo(id: string) {
    await watchRun(id);
    const d = getAgentEntry(id)?.detail;
    if (!d) { setError('载入回放失败：找不到该运行记录。'); return; }
    setTb((v) => ({ ...v, symbol: d.symbol, interval: d.interval }));
    const t = performance.now();
    setDemoNow(t); setDemo({ detail: d, started: t }); setTab('stream');
  }
  useEffect(() => { if (frame?.done) setNotice('逐帧回放结束。'); }, [frame?.done]);

  /* ---------------------------------------------------------------- view */

  const steps = flowSteps(shown, preview);
  const s1 = shown?.stage1 ?? null;
  const supports = s1?.support_levels?.length ? s1.support_levels : shown?.window_features.supports ?? [];
  const resistances = s1?.resistance_levels?.length ? s1.resistance_levels : shown?.window_features.resistances ?? [];
  const nextState = shown?.stage2?.next_state_forecast;
  let nextValue = '—';
  if (nextState?.unpredictable) nextValue = '不可预测';
  else if (nextState?.top_state) nextValue = MARKET_STATE_LABEL[nextState.top_state];
  const summary = [
    { key: 'dir', label: '当前方向', value: s1 ? DIRECTION_LABEL[s1.direction] : '—', tone: s1?.direction ?? 'none' },
    { key: 'state', label: '盘面状态', value: s1 ? MARKET_STATE_LABEL[s1.market_state] : '—', tone: 'none' },
    { key: 'next', label: '下一状态预期', value: nextValue, tone: 'none' },
    { key: 'sup', label: '最近支撑', value: agentPrice(nearestLevel(supports, reference, 'support'), zen), tone: 'support' },
    { key: 'res', label: '最近阻力', value: agentPrice(nearestLevel(resistances, reference, 'resistance'), zen), tone: 'resistance' },
  ];
  let caption = '实时缓存';
  if (demo) caption = `逐帧回放 ${Math.round(Math.min(1, (demoNow - demo.started) / DEMO_MS) * 100)}%`;
  else if (shown) caption = `快照 · ${shown.bars.length} 根已收盘`;

  // Tabs: selection follows focus; arrows / Home / End move between tabs.
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = TABS.findIndex((t) => t.id === tab);
    const targets: Record<string, number> = { ArrowRight: (at + 1) % TABS.length, ArrowLeft: (at + TABS.length - 1) % TABS.length, Home: 0, End: TABS.length - 1 };
    const next = targets[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const id = TABS[next]?.id;
    if (!id) return;
    setTab(id);
    document.getElementById(`ag-tab-${id}`)?.focus();
  };

  return (
    <section className="ag-page" aria-labelledby="page-title">
      <header className="ag-head">
        <h1 id="page-title">盘面 Agent</h1>
        {preview && <p className="ag-head-meta">
          {preview.closed_bar_count} 根已收盘{preview.forming_bar_open_time ? ' · 有实时未收盘棒' : ''}
          {preview.playbook_active ? ` · 我的交易系统：${maskPrices(preview.playbook_name || '已启用', zen)}` : ' · 中性结构规则'}
          {` · 本地知识库 ${preview.memory_entry_count} · 同品种案例 ${preview.matching_case_count}`}
        </p>}
      </header>

      <AgentToolbar value={tb} onChange={patchTb} symbols={symbols} countdown={wait.seconds} waiting={wait.waiting} submit={submit}
        running={running} busy={busy} zen={zen} onSubmit={onSubmit} onCancel={() => void onCancel()} onImport={() => setCsvOpen(true)} />

      {error && <div className="ag-alert is-error" role="alert"><span>{maskPrices(error, zen)}</span><button type="button" className="ag-link" onClick={() => setError(null)}>关闭</button></div>}
      {(notice || preview?.fetch_notice || entry?.error) && <div className="ag-alert" role="status">
        <span>{maskPrices(entry?.error ? `本次分析：${entry.error}` : notice || preview?.fetch_notice || '', zen)}</span>
        {notice && <button type="button" className="ag-link" onClick={() => setNotice(null)}>关闭</button>}
      </div>}
      {demo && <div className="ag-alert is-demo" role="status"><span>🎬 正在逐帧回放 {demo.detail.symbol} {demo.detail.interval} 的历史分析，追问已锁定。</span>
        <button type="button" className="ag-link" onClick={() => setDemo(null)}>退出演示</button></div>}

      <ol className="ag-flowbar" aria-label="分析进度" data-testid="agent-flowbar">
        {steps.map((s) => <li key={s.key} className={`is-${s.state}`} aria-current={s.state === 'active' ? 'step' : undefined}><i aria-hidden="true" />{s.label}</li>)}
      </ol>
      <dl className="ag-summary" data-testid="agent-summary">
        {summary.map((c) => <div key={c.key} className={`is-${c.tone}`}><dt>{c.label}</dt><dd>{c.value}</dd></div>)}
      </dl>

      <div className="ag-main">
        <AgentChart series={series} interval={shown?.interval ?? tb.interval} symbol={shown?.symbol ?? tb.symbol} zen={zen} plan={plan} direction={direction}
          loading={loadingCache} refreshing={refreshing} caption={caption} onRefresh={() => void refreshMarket()} onPrefill={draft ? prefill : null} />
        <section className="ag-pane" aria-label="分析台">
          <div className="ag-tabs" role="tablist" aria-label="分析台视图" onKeyDown={onTabKey}>
            {TABS.map((t) => <button key={t.id} id={`ag-tab-${t.id}`} type="button" role="tab" aria-selected={tab === t.id} tabIndex={tab === t.id ? 0 : -1}
              data-testid={`agent-tab-${t.id}`} onClick={() => setTab(t.id)}>{t.label}</button>)}
          </div>
          <div className="ag-panel" role="tabpanel" aria-labelledby={`ag-tab-${tab}`} tabIndex={-1}>
            {tab === 'stream' && <StreamTab detail={shown} live={live} chatLive={demo ? null : entry?.chatLive ?? null} events={demo ? [] : entry?.events ?? []} zen={zen} demo={Boolean(demo)}
              canChat={Boolean(shown && shown.state === 'DONE' && !demo)} onSend={async (m) => { if (shown) await sendFollowup(shown.id, m); }} />}
            {tab === 'decision' && <DecisionTab detail={frame && !frame.showPlan ? null : shown} zen={zen} />}
            {tab === 'tree' && <TreeTab gates={trace.gates} strategy={trace.strategy} terminal={trace.terminal} shortCircuited={trace.short} zen={zen} />}
            {tab === 'viz' && <DecisionFlowCanvas gates={trace.gates} strategy={trace.strategy} terminal={trace.terminal} shortCircuited={trace.short} zen={zen}
              externalProgress={frame ? frame.treeSteps : null} />}
            {tab === 'history' && <HistoryTab currentId={shown?.id ?? null} reload={historyRev} defaultSymbol={tb.symbol} zen={zen}
              onLoad={(id) => void load(id)} onDemo={(id) => void startDemo(id)} onDeleted={(id) => { if (demo?.detail.id === id) setDemo(null); forgetRun(id); }} />}
            {tab === 'debug' && <DebugTab detail={shown} zen={zen} />}
          </div>
        </section>
      </div>

      <CsvImportDialog open={csvOpen} zen={zen} symbol={tb.symbol} interval={tb.interval} onClose={() => setCsvOpen(false)}
        onImported={(text, s, i) => { setCsvOpen(false); setNotice(text); setTb((v) => ({ ...v, symbol: s, interval: i, source: 'LOCAL' })); setReload((v) => v + 1); }} />
    </section>
  );
}
