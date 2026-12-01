import { InfoTip } from '../../components/ui/InfoTip';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, BookOpenCheck, Crosshair, History } from 'lucide-react';
import { api } from '../../contracts/api';
import type { MAEMFEScatterPoint, Theme, TradeDetail } from '../../contracts/types';
import { useEChart } from '../statistics/shared/echarts';
import type { ChartOption } from '../statistics/shared/echarts';
import { fmtMoney, fmtPrice, fmtR, holdMinutes, num, tone, toneClass } from '../statistics/shared/format';
import { alpha, errorText, escapeHTML, useThemeColors } from '../statistics/shared/hooks';
import { AdherenceBadge, DirectionBadge, Empty, ErrorBanner, GradeBadge, Loading, StyleBadge } from '../statistics/shared/ui';

interface Props {
  points: MAEMFEScatterPoint[] | null; loading: boolean; error: string | null; onRetry: () => void;
  zen: boolean; theme: Theme; onOpenDay: (trade: TradeDetail) => void; onOpenHistory: (trade: TradeDetail) => void;
  onDrill: (excursion: 'MAE_DEEP' | 'GAVE_BACK' | 'CLEAN') => void;
}

/** "Gave back": the trade reached ≥1R of open profit but closed below a third of it. */
const gaveBack = (p: MAEMFEScatterPoint) => {
  const mfe = num(p.mfe_r) ?? 0, r = num(p.realized_r);
  return mfe >= 1 && r != null && r < mfe / 3;
};

export function MaeMfeCard({ points, loading, error, onRetry, zen, theme, onOpenDay, onOpenHistory, onDrill }: Props) {
  const host = useRef<HTMLElement>(null);
  const colors = useThemeColors(host, theme);
  const data = useMemo(() => points ?? [], [points]);
  const [pick, setPick] = useState<{ data: MAEMFEScatterPoint[]; id: string } | null>(null);
  const selected = pick?.data === data ? pick.id : null;
  const setSelected = (id: string | null) => setPick(id ? { data, id } : null);
  const attention = useMemo(() => data
    .filter((p) => (num(p.mae_r) ?? 0) >= 1 || gaveBack(p))
    .sort((a, b) => Math.max(num(b.mae_r) ?? 0, (num(b.mfe_r) ?? 0) - (num(b.realized_r) ?? 0))
      - Math.max(num(a.mae_r) ?? 0, (num(a.mfe_r) ?? 0) - (num(a.realized_r) ?? 0)))
    .slice(0, 5), [data]);
  const [detail, setDetail] = useState<{ trade: TradeDetail | null; error: string | null; loading: boolean }>({ trade: null, error: null, loading: false });

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setDetail({ trade: null, error: null, loading: true });
    api.getTrade(selected, controller.signal).then(
      (trade) => setDetail({ trade, error: null, loading: false }),
      (e: unknown) => { if (!controller.signal.aborted) setDetail({ trade: null, error: errorText(e), loading: false }); });
    return () => controller.abort();
  }, [selected]);

  const stats = useMemo(() => ({
    deep: data.filter((p) => (num(p.mae_r) ?? 0) >= 1).length,
    gave: data.filter(gaveBack).length,
    clean: data.filter((p) => (num(p.mae_r) ?? 0) < 0.5 && (num(p.realized_r) ?? 0) > 0).length,
  }), [data]);

  const option = useMemo<ChartOption | null>(() => {
    if (!colors || data.length === 0) return null;
    const maxX = Math.max(1.6, ...data.map((p) => num(p.mae_r) ?? 0)) * 1.08;
    const maxY = Math.ceil(Math.max(2.2, ...data.map((p) => num(p.mfe_r) ?? 0)) * 1.05);
    const colorOf = (p: MAEMFEScatterPoint) => {
      const t = tone(p.realized_r);
      if (t === 'positive') return colors.positive;
      if (t === 'negative') return colors.negative;
      return colors.quiet;
    };
    const quadrant = (x0: number, x1: number, y0: number, y1: number, text: string, tint: string) => [
      { xAxis: x0, yAxis: y0, itemStyle: { color: alpha(tint, 0.06) }, label: { show: true, formatter: text, color: colors.quiet, fontSize: 11,
        position: 'insideTopLeft' as const } },
      { xAxis: x1, yAxis: y1 },
    ];
    return {
      animationDuration: 360,
      grid: { left: 52, right: 58, top: 26, bottom: 44 },
      tooltip: {
        trigger: 'item', confine: true, backgroundColor: colors.heroBg, borderColor: colors.border, textStyle: { color: colors.heroText, fontSize: 12 },
        formatter: (params: unknown) => {
          const i = typeof params === 'object' && params !== null && 'dataIndex' in params && typeof params.dataIndex === 'number' ? params.dataIndex : -1;
          const p = data[i];
          if (!p) return '';
          return `<div style="line-height:1.6"><b>${escapeHTML(p.trading_day)} · ${escapeHTML(p.symbol)} · ${p.direction === 'LONG' ? '做多' : '做空'}${p.grade === 'NONE' ? '' : ` · ${escapeHTML(p.grade)}`}</b>
            <div>MAE 最大浮亏 <b style="float:right;margin-left:12px">${escapeHTML(fmtR(p.mae_r))}</b></div>
            <div>MFE 最大浮盈 <b style="float:right;margin-left:12px">${escapeHTML(fmtR(p.mfe_r))}</b></div>
            <div>Realized <b style="float:right;margin-left:12px;color:${tone(p.realized_r) === 'negative' ? colors.heroNegative : colors.heroPositive}">${escapeHTML(fmtR(p.realized_r))}</b></div>
            ${gaveBack(p) ? `<div style="color:${colors.heroWarning}">浮盈回吐</div>` : ''}<div style="color:${colors.heroMuted}">点击查看详情</div></div>`;
        },
      },
      xAxis: { type: 'value', name: 'MAE 最大浮亏 (R)', nameLocation: 'middle', nameGap: 28, min: 0, max: Number(maxX.toFixed(1)),
        nameTextStyle: { color: colors.muted }, axisLabel: { color: colors.quiet, formatter: '{value}R' },
        axisLine: { lineStyle: { color: colors.border } }, splitLine: { lineStyle: { color: alpha(colors.border, 0.45) } } },
      yAxis: { type: 'value', name: 'MFE 最大浮盈 (R)', nameLocation: 'middle', nameGap: 38, min: 0, max: maxY,
        nameTextStyle: { color: colors.muted }, axisLabel: { color: colors.quiet, formatter: '{value}R' },
        axisLine: { lineStyle: { color: colors.border } }, splitLine: { lineStyle: { color: alpha(colors.border, 0.45) } } },
      series: [{
        type: 'scatter', symbolSize: (_: unknown, params: { dataIndex: number }) => {
          const p = data[params.dataIndex];
          return p ? 7 + Math.min(9, Math.abs(num(p.realized_r) ?? 0) * 2.5) + (p.trade_id === selected ? 8 : 0) : 8;
        },
        data: data.map((p) => ({
          value: [num(p.mae_r) ?? 0, num(p.mfe_r) ?? 0],
          symbol: p.grade === 'F' ? 'diamond' : tone(p.realized_r) === 'negative' ? 'emptyCircle' : 'circle',
          itemStyle: {
            color: alpha(colorOf(p), p.trade_id === selected ? 1 : 0.72),
            borderColor: gaveBack(p) ? colors.warning : p.trade_id === selected ? colors.text : 'transparent', borderWidth: gaveBack(p) || p.trade_id === selected ? 2 : 0,
          },
        })),
        markLine: { silent: true, symbol: 'none', label: { color: colors.muted, fontSize: 10 },
          lineStyle: { type: 'dashed', color: colors.muted },
          data: [{ xAxis: 1, label: { formatter: '止损 1R' } }, { yAxis: 1, label: { formatter: '浮盈 1R' } }] },
        markArea: { silent: true, data: [
          quadrant(0, 1, 1, maxY, '① 浮亏小 · 浮盈足（理想区）', colors.positive),
          quadrant(1, maxX, 1, maxY, '② 先扛后赚（止损偏宽）', colors.warning),
          quadrant(1, maxX, 0, 1, '③ 被扫 / 逆势扛单', colors.negative),
          quadrant(0, 1, 0, 1, '④ 小波动 · 早离场', colors.quiet),
        ] as never }, // SAFETY: ECharts accepts [start, end] coordinate pairs; its d.ts types each pair narrowly.
      }],
    };
  }, [colors, data, selected]);

  const chartRef = useEChart(option, ({ dataIndex }) => {
    const p = data[dataIndex];
    if (p) setSelected(p.trade_id);
  });
  const t = detail.trade?.id === selected ? detail.trade : null;

  return (
    <section className="ix-card an-card" aria-labelledby="ix-mae-title" ref={host}>
      <div className="ix-card-head">
        <div>
          <h2 id="ix-mae-title"><span className="an-layer">L5</span><Crosshair size={17} aria-hidden="true" />MAE / MFE 四象限<InfoTip content="横轴为最大浮亏、纵轴为最大浮盈，单位 1R。实心绿圆为盈利，空心红环为亏损，菱形为 F 违纪；琥珀描边为浮盈 ≥1R 后实现收益低于其三分之一。点快筛胶囊查看对应交易，点散点或右侧重点交易查看单笔详情。" /></h2>
        </div>
      </div>
      {data.length > 0 && <div className="an-quads" role="group" aria-label="象限快筛">
        <span className="an-quad is-static"><small>样本</small><b>{data.length} 笔</b></span>
        <button type="button" className="an-quad is-neg" disabled={!stats.deep} onClick={() => onDrill('MAE_DEEP')}>
          <small>MAE ≥ 1R（扛过止损）</small><b>{stats.deep} 笔 <ArrowUpRight size={13} aria-hidden="true" /></b></button>
        <button type="button" className="an-quad is-warn" disabled={!stats.gave} onClick={() => onDrill('GAVE_BACK')}>
          <small>浮盈 ≥1R 后大幅回吐</small><b>{stats.gave} 笔 <ArrowUpRight size={13} aria-hidden="true" /></b></button>
        <button type="button" className="an-quad is-pos" disabled={!stats.clean} onClick={() => onDrill('CLEAN')}>
          <small>浮亏 &lt; 0.5R 且盈利</small><b>{stats.clean} 笔 <ArrowUpRight size={13} aria-hidden="true" /></b></button>
      </div>}
      {error && <ErrorBanner message={`MAE/MFE 读取失败：${error}`} onRetry={onRetry} />}
      {loading && !points && <Loading />}
      <div className="ix-mae-layout">
        <div className="ix-echart-wrap">
          <div className="ix-echart ix-echart-scatter" ref={chartRef} role="img" aria-label={`MAE/MFE 散点图，${data.length} 笔交易`} />
          {!loading && data.length === 0 && !error && <Empty title="暂无 MAE/MFE 样本">录单时填写初始止损、最大浮亏价与最大浮盈价，即可诊断止损与离场质量。</Empty>}
        </div>
        <aside className="ix-mae-detail" aria-live="polite" aria-label="选中交易详情">
          {!selected && <>
            <header><b>重点关注交易</b><InfoTip content="从 MAE ≥1R 或浮盈大幅回吐的交易中，按最大浮亏与回吐 R 两者较大值降序取前 5 笔。点选可聚焦散点并打开详情。" /></header>
            <ol className="an-attention">
              {attention.map((p) => <li key={p.trade_id}><button type="button" onClick={() => setSelected(p.trade_id)}>
                <span><b>{p.symbol}</b><small>{p.trading_day}</small><ArrowUpRight size={14} aria-hidden="true" /></span>
                <span><small>MAE {fmtR(p.mae_r)} · MFE {fmtR(p.mfe_r)}</small><b className={toneClass(p.realized_r)}>{fmtR(p.realized_r)}</b></span>
                <small className="ix-warn-text">{gaveBack(p) ? '浮盈回吐' : '扛过止损'}{p.grade === 'F' ? ' · F 违纪' : ''}</small>
              </button></li>)}
            </ol>
            {attention.length === 0 && <p className="ix-quiet">{data.length ? '当前样本没有扛过止损或大幅回吐的交易。' : '暂无可诊断样本。'}</p>}
          </>}
          {selected && <button type="button" className="ix-drill" onClick={() => setSelected(null)}>返回重点交易</button>}
          {selected && detail.loading && <Loading />}
          {selected && detail.error && <ErrorBanner message={detail.error} />}
          {t && <>
            <header>
              <b>{t.symbol}</b> <span className="ix-quiet">{t.trading_day}</span>
              <span className="ix-mae-badges"><DirectionBadge direction={t.direction} /><StyleBadge style={t.trade_style} /><GradeBadge grade={t.grade} size="sm" /></span>
            </header>
            <dl className="ix-kv">
              <div><dt>入场 → 出场</dt><dd>{fmtPrice(t.avg_entry_price, zen)} → {fmtPrice(t.avg_exit_price, zen)}</dd></div>
              <div><dt>初始止损</dt><dd>{fmtPrice(t.initial_stop_price, zen)}</dd></div>
              <div><dt>MAE</dt><dd>{fmtR(t.mae_r)} <small>@ {fmtPrice(t.mae_price, zen)}</small></dd></div>
              <div><dt>MFE</dt><dd>{fmtR(t.mfe_r)} <small>@ {fmtPrice(t.mfe_price, zen)}</small></dd></div>
              <div><dt>Realized</dt><dd className={toneClass(t.realized_r)}>{fmtR(t.realized_r)}</dd></div>
              <div><dt>净盈亏</dt><dd className={toneClass(t.net_pnl)}>{fmtMoney(t.net_pnl, zen)}</dd></div>
              <div><dt>持仓</dt><dd>{holdMinutes(t.opened_at, t.closed_at)}</dd></div>
              <div><dt>执行度</dt><dd><AdherenceBadge value={t.plan_adherence} /></dd></div>
            </dl>
            {t.setup_tags.length > 0 && <p className="ix-tags">{t.setup_tags.map((s) => <span key={s} className="ix-tag">{s}</span>)}</p>}
            {t.mistake_tags.length > 0 && <p className="ix-tags">{t.mistake_tags.map((s) => <span key={s} className="ix-tag ix-tag-warn">{s}</span>)}</p>}
            {t.notes_md && <p className="ix-mae-notes">{t.notes_md.split('<!-- entry-checklist -->')[0]?.slice(0, 220)}</p>}
            <div className="an-mae-actions">
              <button type="button" className="ix-btn ix-btn-sm" onClick={() => onOpenHistory(t)}><History size={13} aria-hidden="true" />在交易历史展开 ↗</button>
              <button type="button" className="ix-btn ix-btn-sm" onClick={() => onOpenDay(t)}><BookOpenCheck size={13} aria-hidden="true" />去当日复盘定位 ↗</button>
            </div>
          </>}
        </aside>
      </div>
    </section>
  );
}
