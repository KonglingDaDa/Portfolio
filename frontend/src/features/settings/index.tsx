import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { BookMarked, BrainCircuit, BriefcaseBusiness, Compass, DatabaseBackup, RefreshCw, Ruler, ShieldAlert, SlidersHorizontal } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { InfoTip } from '../../components/ui/InfoTip';
import { InstrumentsPanel } from './InstrumentsPanel';
import { RedLinesPanel } from './RedLinesPanel';
import { TradingPlaybookPanel } from './TradingPlaybookPanel';
import { PatternCardsPanel } from './PatternCardsPanel';
import { AIPrefsPanel } from './AIPrefsPanel';
import { BackupPanel } from './BackupPanel';
import { MemoryKnowledgePanel } from './MemoryKnowledgePanel';
import { StockPrefsPanel } from './StockPrefsPanel';
import { UpdatePanel } from './UpdatePanel';
import { SETTINGS_TAB_PARAM } from './updateStore';
import './settings.css';

const tabs = [
  { id: 'instruments', label: '品种规格', icon: Ruler, Panel: InstrumentsPanel },
  { id: 'stocks', label: '股票组合', icon: BriefcaseBusiness, Panel: StockPrefsPanel },
  { id: 'red-lines', label: '纪律红线', icon: ShieldAlert, Panel: RedLinesPanel },
  { id: 'playbook', label: '我的交易系统', icon: Compass, Panel: TradingPlaybookPanel },
  { id: 'patterns', label: '形态卡片库', icon: BookMarked, Panel: PatternCardsPanel },
  { id: 'memory', label: '知识库与长期记忆', icon: BrainCircuit, Panel: MemoryKnowledgePanel },
  { id: 'ai-prefs', label: 'AI 与界面偏好', icon: SlidersHorizontal, Panel: AIPrefsPanel },
  { id: 'backup', label: '备份与迁移', icon: DatabaseBackup, Panel: BackupPanel },
  { id: 'update', label: '软件更新', icon: RefreshCw, Panel: UpdatePanel },
] as const;
type TabID = typeof tabs[number]['id'];
const storageKey = 'portfolio.settings.tab';
const isTabID = (value: string | null): value is TabID => tabs.some((t) => t.id === value);

function initialTab(): TabID {
  const linked = new URLSearchParams(window.location.search).get(SETTINGS_TAB_PARAM);
  if (isTabID(linked)) return linked;
  try {
    const saved = window.sessionStorage.getItem(storageKey);
    if (isTabID(saved)) return saved;
  } catch { /* storage disabled: start on the first tab */ }
  return 'instruments';
}

export function SettingsPage() {
  const { search, updateSearchParams } = useAppShell();
  const [active, setActive] = useState<TabID>(initialTab);
  const refs = useRef(new Map<TabID, HTMLButtonElement>());

  const select = useCallback((id: TabID, focus = false) => {
    setActive(id);
    try { window.sessionStorage.setItem(storageKey, id); } catch { /* keep in memory */ }
    if (focus) refs.current.get(id)?.focus();
  }, []);

  // Consume the deep link (also when the page is already open, e.g. the sidebar update badge).
  const linkedTab = new URLSearchParams(search).get(SETTINGS_TAB_PARAM);
  useEffect(() => {
    if (linkedTab === null) return;
    if (isTabID(linkedTab)) select(linkedTab);
    updateSearchParams({ [SETTINGS_TAB_PARAM]: null });
  }, [linkedTab, select, updateSearchParams]);

  // Selection follows focus in reading order, including when the tabs wrap.
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex((t) => t.id === active);
    const last = tabs.length - 1;
    const targets: Partial<Record<string, number>> = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    };
    const next = targets[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const tab = tabs[next];
    if (tab) select(tab.id, true);
  }

  const current = tabs.find((t) => t.id === active) ?? tabs[0];
  const Panel = current.Panel;
  return (
    <section className="pf-page st-page" aria-labelledby="page-title">
      <header className="pf-head">
        <h1 id="page-title" className="st-heading">设置与数据中心<InfoTip label="设置与数据中心说明" content="品种规格单真源、股票账户与组合偏好、个人纪律红线、我的交易系统（自由编写、填写后注入日内 AI）、原书形态卡片、AI 接口（主模型 / Jev / Embedding / 白名单搜索）与界面偏好、知识库与长期记忆、跨 Windows ↔ Mac 的整包备份迁移，以及经 Ed25519 验签的软件自更新。" /></h1>
      </header>
      <div className="st-tabs" role="tablist" aria-label="设置分组" onKeyDown={onKey}>
        {tabs.map((t) => {
          const Icon = t.icon;
          const selected = t.id === active;
          return (
            <button key={t.id} type="button" role="tab" id={`settings-tab-${t.id}`} aria-selected={selected} tabIndex={selected ? 0 : -1}
              ref={(el) => { if (el) refs.current.set(t.id, el); else refs.current.delete(t.id); }} onClick={() => select(t.id)}>
              <Icon size={16} aria-hidden="true" />{t.label}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" aria-labelledby={`settings-tab-${current.id}`} className="st-panel">
        <Panel />
      </div>
    </section>
  );
}
