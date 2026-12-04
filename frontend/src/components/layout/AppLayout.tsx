import { useEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { BarChart3, ChevronRight, Eye, EyeOff, Menu, Moon, PanelLeftClose, PanelLeftOpen, Search, Sun, X } from 'lucide-react';
import { DateFieldPopover, MonthFieldPopover } from '../ui/DatePopover';
import { resumeRemoteDiagnoses, useActiveDiagnosisCount } from '../../features/journal/diagnosisStore';
import { resumeAgentRuns, useActiveAgentRunCount } from '../../features/agent/agentStore';
import { SETTINGS_TAB_PARAM, updateBadge, useUpdateSnapshot } from '../../features/settings/updateStore';
import type { UpdateBadge } from '../../features/settings/updateStore';
import { useAppShell } from './AppShellContext';
import { CommandPalette } from './CommandPalette';
import { allPages, intradayPages, settingsPage, stockPages } from './navigation';
import type { PageID } from './navigation';
import { PillToggle } from './PillToggle';
import { QuantPulse } from './QuantPulse';
import './shell.css';

/** Data workbenches stretch on ultra-wide screens; journal keeps its reading width, entry/settings stay narrow. */
const dataPages: ReadonlySet<PageID> = new Set<PageID>(['statistics', 'agent', 'analytics', 'history', 'stocks-overview', 'stocks-holdings', 'stocks-performance', 'stocks-activities']);

const isApple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);
const themeName = { light: '亮色', dark: '深色' } as const;

/** Calm sidebar pill next to 「设置与数据中心」; text and tooltip per update badge kind. */
function updatePill(badge: NonNullable<UpdateBadge>) {
  const version = badge.version ? ` ${badge.version}` : '';
  if (badge.kind === 'ready') return { text: '新版就绪', title: `新版本${version} 已下载并通过验签预检，点击前往「软件更新」重启生效` };
  if (badge.kind === 'available') return { text: '有新版', title: `发现新版本${version}，点击前往「软件更新」查看` };
  return { text: '更新中', title: `正在重启到${version || '新版本'}，完成后自动刷新` };
}

/**
 * Which global controls actually drive the current page. Controls a page ignores are not rendered,
 * so the topbar never shows a filter that silently does nothing.
 */
function topbarScope(page: PageID) {
  const intraday = !page.startsWith('stocks-') && page !== 'settings';
  // #agent reads prices, not ledger amounts: only the workbook (which ledger's playbook and cases to mount) applies.
  return {
    workbook: intraday,
    unit: intraday && page !== 'agent',
    month: page === 'statistics' || page === 'analytics',
    date: page === 'journal',
  };
}

export function AppLayout({ children }: { children: ReactNode }) {
  const { page, prefs, prefsReady, savingPrefs, updatePrefs, workbooks, workbookId, setWorkbookId,
    date, setDate, month, setMonth, focusMode, setFocusMode, error, retry, navigate } = useAppShell();
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 48rem)').matches);
  const sidebarRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const drawerOpen = mobile && menuOpen && !focusMode;
  const widthClass = page === 'entry' || page === 'settings' ? ' is-narrow' : '';
  const dataWidth = dataPages.has(page) ? 'data' : undefined;
  const visibleWorkbooks = workbooks.filter((book) => !book.is_archived);
  const journalWorkbookId = visibleWorkbooks.find((book) => book.id === workbookId)?.id ?? visibleWorkbooks.find((book) => book.kind === 'LIVE')?.id ?? visibleWorkbooks[0]?.id ?? '';
  // Journal AI diagnoses outlive the journal page; the sidebar keeps them visible from every page.
  const activeDiagnosisCount = useActiveDiagnosisCount();
  const activeAgentRuns = useActiveAgentRunCount();
  const update = updateBadge(useUpdateSnapshot());

  // After a reload, re-attach to server diagnosis jobs that are still running.
  useEffect(() => { void resumeRemoteDiagnoses(); void resumeAgentRuns(); }, []);

  useEffect(() => {
    if (page === 'journal' && journalWorkbookId && workbookId !== journalWorkbookId) setWorkbookId(journalWorkbookId);
  }, [page, journalWorkbookId, workbookId, setWorkbookId]);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 48rem)');
    const resize = () => { setMobile(query.matches); setMenuOpen(false); };
    const close = () => setMenuOpen(false);
    query.addEventListener('change', resize);
    window.addEventListener('hashchange', close);
    return () => { query.removeEventListener('change', resize); window.removeEventListener('hashchange', close); };
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    closeButtonRef.current?.focus({ preventScroll: true });
    function trapFocus(event: KeyboardEvent) {
      if (event.key !== 'Tab') return;
      const controls = sidebarRef.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)');
      const first = controls?.[0], last = controls?.[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    window.addEventListener('keydown', trapFocus);
    return () => {
      window.removeEventListener('keydown', trapFocus);
      if (window.matchMedia('(max-width: 48rem)').matches) menuButtonRef.current?.focus({ preventScroll: true });
    };
  }, [drawerOpen]);
  const current = allPages.find((item) => item.id === page) ?? intradayPages[0];
  const section = page === 'settings' ? '工作区' : page.startsWith('stocks-') ? '股票投资' : '日内交易';
  const controlsDisabled = !prefsReady || savingPrefs;
  const scope = topbarScope(page);
  const nextUnit = prefs.unit === 'R' ? '$' : 'R';
  const nextTheme = prefs.theme === 'dark' ? 'light' : 'dark';

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenuOpen(false);
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'Backslash') {
        event.preventDefault();
        setFocusMode(!focusMode);
      }
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setMenuOpen(false);
        setPaletteOpen((open) => !open);
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [focusMode, setFocusMode]);

  /** With an update waiting, the settings entry opens straight on 「软件更新」 (plain clicks only; modified clicks keep browser behaviour). */
  function followLink(event: MouseEvent<HTMLAnchorElement>, toUpdateTab: boolean) {
    setMenuOpen(false);
    const modified = event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    if (!toUpdateTab || modified) return;
    event.preventDefault();
    navigate('settings', { params: { [SETTINGS_TAB_PARAM]: 'update' } });
  }

  function renderLink(item: typeof settingsPage) {
    const Icon = item.icon;
    const aiBadge = item.id === 'journal' && activeDiagnosisCount > 0;
    const agentBadge = item.id === 'agent' && activeAgentRuns > 0;
    const pill = item.id === 'settings' && update ? updatePill(update) : null;
    return <li key={item.id} className={[aiBadge || agentBadge || pill ? 'nav-has-badge' : '', pill ? 'nav-has-update' : ''].filter(Boolean).join(' ') || undefined}><a href={`#${item.id}`} aria-current={page === item.id ? 'page' : undefined}
      onClick={(event) => followLink(event, pill !== null)} data-testid={`nav-${item.id}`}><Icon size={16} aria-hidden="true" /><span>{item.label}</span></a>
      {agentBadge && <span className="nav-ai-pill" data-testid="nav-agent-running" role="status" title={`盘面 Agent 后台有 ${activeAgentRuns} 个分析任务正在进行`}>
        <i aria-hidden="true" />分析中
      </span>}
      {aiBadge && <span className="nav-ai-pill" data-testid="nav-journal-ai-running" role="status"
        title={`复盘日志后台有 ${activeDiagnosisCount} 天 AI 诊断正在进行`}>
        <i aria-hidden="true" />{activeDiagnosisCount === 1 ? '诊断中' : `${activeDiagnosisCount}天诊断中`}
      </span>}
      {pill && update && <span className={`nav-update-pill is-${update.kind}`} data-testid="nav-settings-update" role="status" title={pill.title}>
        <i aria-hidden="true" />{pill.text}
      </span>}
    </li>;
  }

  return (
    <div className={`app-shell${focusMode ? ' is-focused' : ''}`}>
      <a className="skip-link" inert={drawerOpen} href="#page-content" onClick={(event) => {
        event.preventDefault();
        document.getElementById('page-content')?.focus();
      }}>跳到主内容</a>
      {drawerOpen && <div className="sidebar-backdrop" aria-hidden="true" onClick={() => setMenuOpen(false)} />}
      <aside ref={sidebarRef} id="sidebar" className={`sidebar${drawerOpen ? ' is-open' : ''}`}
        role={drawerOpen ? 'dialog' : undefined} aria-modal={drawerOpen ? true : undefined} aria-label={drawerOpen ? '页面导航' : undefined}>
        <button ref={closeButtonRef} type="button" className="icon-button sidebar-close" aria-label="关闭页面导航" onClick={() => setMenuOpen(false)}>
          <X size={16} aria-hidden="true" />
        </button>
        <a className="brand" href="#statistics" onClick={() => setMenuOpen(false)}>
          <span className="brand-icon"><BarChart3 size={20} aria-hidden="true" /></span>
          <span><strong>Portfolio</strong><small>Investment &amp; Trading</small></span>
        </a>
        <nav className="main-navigation" aria-label="主要导航">
          <div className="nav-group">
            <p>日内交易</p>
            <ul>{intradayPages.map(renderLink)}</ul>
          </div>
          {prefs.show_stocks_section && <div className="nav-group">
            <p>股票投资</p>
            <ul>{stockPages.map(renderLink)}</ul>
          </div>}
        </nav>
        <QuantPulse />
        <nav className="main-navigation nav-foot" aria-label="设置入口">
          <ul className="nav-bottom">{renderLink(settingsPage)}</ul>
        </nav>
      </aside>
      <div className="app-main" inert={drawerOpen}>
        <header className="topbar">
          <div className={`topbar-inner${widthClass}`} data-width={dataWidth}>
            <div className="topbar-heading">
              <button ref={menuButtonRef} className="icon-button mobile-menu" type="button" aria-label="页面导航" aria-controls="sidebar"
                aria-expanded={drawerOpen} onClick={() => {
                  if (focusMode) { setFocusMode(false); setMenuOpen(true); } else setMenuOpen(!menuOpen);
                }}><Menu size={16} aria-hidden="true" /></button>
              <nav className="breadcrumb" aria-label="当前位置">
                <span>{section}</span><ChevronRight size={16} aria-hidden="true" /><strong>{current?.label}</strong>
              </nav>
            </div>
            <div className="toolbar" role="group" aria-label="全局视图设置">
              <button type="button" className="shell-cmdk" aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K"
                aria-label="命令面板：跳转页面、切换模式、日期直达与搜索交易" onClick={() => setPaletteOpen(true)}>
                <Search size={16} aria-hidden="true" /><span className="shell-cmdk-text">搜索 / 跳转</span>
                <kbd aria-hidden="true">{isApple ? '⌘' : 'Ctrl'} K</kbd>
              </button>
              {scope.workbook && <select className="workbook-control" aria-label="工作表" value={page === 'journal' ? journalWorkbookId : workbookId ?? ''} onChange={(event) => setWorkbookId(event.target.value || null)}>
                {page !== 'journal' && <option value="">全部实盘合并</option>}
                {visibleWorkbooks.map((book) => <option key={book.id} value={book.id}>{book.name}</option>)}
              </select>}
              {scope.unit && <PillToggle active={prefs.unit === 'R' ? 'start' : 'end'} start="R" end="$" disabled={controlsDisabled} busy={savingPrefs}
                label={`计价单位：${prefs.unit}，点击切换为 ${nextUnit}`} title={`切换为 ${nextUnit === '$' ? '$ 美元' : 'R 倍数'}`}
                onToggle={() => void updatePrefs({ unit: nextUnit })} />}
              {scope.month && <MonthFieldPopover pill value={month} onChange={setMonth} label="月份" />}
              {scope.date && <DateFieldPopover pill value={date} onChange={setDate} label="日期" />}
              <button className="icon-button" type="button" aria-label="专注模式" title="专注模式（Ctrl+Shift+\）" aria-controls="sidebar"
                aria-pressed={focusMode} onClick={() => setFocusMode(!focusMode)}>
                {focusMode ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
              </button>
              <button className="icon-button" type="button" aria-pressed={prefs.zen_mode} aria-label="隐私模式" title="隐私模式"
                disabled={controlsDisabled} onClick={() => void updatePrefs({ zen_mode: !prefs.zen_mode })}>
                {prefs.zen_mode ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
              </button>
              <PillToggle active={prefs.theme === 'dark' ? 'end' : 'start'} start={<Sun size={16} />} end={<Moon size={16} />} disabled={controlsDisabled} busy={savingPrefs}
                label={`界面主题：${themeName[prefs.theme]}，点击切换为${themeName[nextTheme]}`} title={`切换为${themeName[nextTheme]}主题`}
                onToggle={() => void updatePrefs({ theme: nextTheme })} />
            </div>
          </div>
        </header>
        {error && <div className="load-error" role="status">{error}<button type="button" onClick={retry} disabled={savingPrefs}>重试</button></div>}
        <main id="page-content" tabIndex={-1} className={`page-content${widthClass}`} data-width={dataWidth}>{children}</main>
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
