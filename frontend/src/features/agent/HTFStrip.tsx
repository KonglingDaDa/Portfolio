import type { AgentHTFSummary } from '../../contracts/types';
import { agentPrice, maskPrices } from './privacy';

const ROLE_LABEL: Record<AgentHTFSummary['role'], string> = { TREND: '趋势', BACKGROUND: '背景' };
const ROLE_TITLE: Record<AgentHTFSummary['role'], string> = { TREND: '趋势周期', BACKGROUND: '背景周期' };
const SWING_LABEL: Record<string, string> = { HH_HL: '上升 HH/HL', LL_LH: '下降 LL/LH', MIXED: '震荡 混合' };
const SWING_TITLE: Record<string, string> = { HH_HL: '高低点抬高 · 上升结构', LL_LH: '高低点降低 · 下降结构', MIXED: '高低点混合 · 震荡结构' };
const EMA_LABEL: Record<string, string> = { above: 'EMA20 上', below: 'EMA20 下', touching: '贴 EMA20', unavailable: 'EMA20 不足' };
const ZONE_LABEL: Record<string, string> = { upper: '上沿', middle: '中部', lower: '下沿' };

/** Tone of one higher-timeframe cell: up / down structure colours the swing word only. */
function swingTone(swing: string | undefined): 'up' | 'down' | 'flat' {
  if (swing === 'HH_HL') return 'up';
  if (swing === 'LL_LH') return 'down';
  return 'flat';
}

/** 多周期背景: one trader's read-out per higher timeframe, split by hairlines. Prices masked in privacy mode. */
export function HTFStrip({ items, zen }: { items: readonly AgentHTFSummary[]; zen: boolean }) {
  if (items.length === 0) return null;
  return (
    <section className="ag-htf" aria-labelledby="ag-htf-title" data-testid="agent-htf-strip">
      <h2 id="ag-htf-title" className="shell-sr-only">多周期背景</h2>
      <ul>
        {items.map((h) => {
          const swing = h.swing_structure ?? '';
          const zone = h.zone ? ZONE_LABEL[h.zone] ?? maskPrices(h.zone, zen) : null;
          const facts = h.status === 'MISSING' ? [] : [
            h.ema_relation ? EMA_LABEL[h.ema_relation] ?? maskPrices(h.ema_relation, zen) : null,
            zone,
            `S ${agentPrice(h.nearest_support, zen)} / R ${agentPrice(h.nearest_resistance, zen)}`,
          ].filter(Boolean).join(' · ');
          return (
            <li key={`${h.role}-${h.interval}`} className={h.status === 'MISSING' ? 'is-missing' : `is-${swingTone(swing)}`}
              title={`${h.interval} ${ROLE_TITLE[h.role]}${zone ? ` · ${zone}` : ''}`}>
              <b>{h.interval} <small>{ROLE_LABEL[h.role]}</small></b>
              {h.status === 'MISSING'
                ? <span className="ag-quiet">{maskPrices(h.note || `本地暂无 ${h.interval} 缓存，刷新行情后自动补齐`, zen)}</span>
                : <>
                  <span className="ag-htf-swing" title={SWING_TITLE[swing]}>{SWING_LABEL[swing] ?? maskPrices(swing || '结构未知', zen)}</span>
                  <span className="ag-htf-facts">{facts}</span>
                </>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
