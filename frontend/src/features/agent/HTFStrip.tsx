import type { AgentHTFSummary } from '../../contracts/types';
import { agentPrice, maskPrices } from './privacy';

const ROLE_LABEL: Record<AgentHTFSummary['role'], string> = { TREND: '趋势周期', BACKGROUND: '背景周期' };
const SWING_LABEL: Record<string, string> = { HH_HL: '高低点抬高 · 上升结构', LL_LH: '高低点降低 · 下降结构', MIXED: '高低点混合 · 震荡结构' };
const EMA_LABEL: Record<string, string> = { above: '价在 EMA20 上方', below: '价在 EMA20 下方', touching: '价贴 EMA20', unavailable: 'EMA20 不足' };
const ZONE_LABEL: Record<string, string> = { upper: '区间上沿', middle: '区间中部', lower: '区间下沿' };

/** Tone of one higher-timeframe cell: up / down structure colours the swing label only. */
function swingTone(swing: string | undefined): 'up' | 'down' | 'flat' {
  if (swing === 'HH_HL') return 'up';
  if (swing === 'LL_LH') return 'down';
  return 'flat';
}

/** 多周期背景共振条: one compact cell per higher timeframe (trend + background), prices masked in privacy mode. */
export function HTFStrip({ items, zen }: { items: readonly AgentHTFSummary[]; zen: boolean }) {
  if (items.length === 0) return null;
  return (
    <section className="ag-htf" aria-label="多周期背景共振" data-testid="agent-htf-strip">
      <h2 className="ag-htf-title">多周期背景</h2>
      <ul>
        {items.map((h) => (
          <li key={`${h.role}-${h.interval}`} className={h.status === 'MISSING' ? 'is-missing' : `is-${swingTone(h.swing_structure)}`}>
            <b>{h.interval}</b><small>{ROLE_LABEL[h.role]}</small>
            {h.status === 'MISSING'
              ? <span className="ag-quiet">{maskPrices(h.note || `本地暂无 ${h.interval} 缓存，刷新行情后自动补齐`, zen)}</span>
              : <>
                <span className="ag-htf-swing">{SWING_LABEL[h.swing_structure ?? ''] ?? maskPrices(h.swing_structure || '结构未知', zen)}</span>
                {h.ema_relation && <span>{EMA_LABEL[h.ema_relation] ?? maskPrices(h.ema_relation, zen)}</span>}
                {h.zone && <span>{ZONE_LABEL[h.zone] ?? maskPrices(h.zone, zen)}</span>}
                <span>支撑 <b className="ag-mono">{agentPrice(h.nearest_support, zen)}</b></span>
                <span>阻力 <b className="ag-mono">{agentPrice(h.nearest_resistance, zen)}</b></span>
              </>}
          </li>
        ))}
      </ul>
    </section>
  );
}
