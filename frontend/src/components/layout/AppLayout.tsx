import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { BarChart3, ChevronRight, Eye, EyeOff, Menu, Moon, PanelLeftClose, PanelLeftOpen, Sun } from 'lucide-react';
import { useAppShell } from './AppShellContext';
import { allPages, intradayPages, settingsPage, stockPages } from './navigation';
import { QuantPulse } from './QuantPulse';

export function AppLayout({ children }: { children: ReactNode }) {
  const { page, prefs, prefsReady, savingPrefs, updatePrefs, workbooks, workbookId, setWorkbookId,
    date, setDate, month, setMonth, focusMode, setFocusMode, error, retry } = useAppShell();
  const [menuOpen, setMenuOpen] = useState(false);
  const current = allPages.find((item) => item.id === page) ?? intradayPages[0];
  const section = page === 'settings' ? '工作区' : page.startsWith('stocks-') ? '股票投资' : '日内交易';
  const controlsDisabled = !prefsReady || savingPrefs;

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenuOpen(false);
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'Backslash') {
        event.preventDefault();
        setFocusMode(!focusMode);
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [focusMode, setFocusMode]);

  function renderLink(item: typeof settingsPage) {
    const Icon = item.icon;
    return <li key={item.id}><a href={`#${item.id}`} aria-current={page === item.id ? 'page' : undefined}
      onClick={() => setMenuOpen(false)}><Icon size={17} aria-hidden="true" /><span>{item.label}</span></a></li>;
  }

  return (
    <div className={`app-shell${focusMode ? ' is-focused' : ''}`}>
      <a className="skip-link" href="#page-content" onClick={(event) => {
        event.preventDefault();
        document.getElementById('page-content')?.focus();
      }}>跳到主内容</a>
      <aside id="sidebar" className={`sidebar${menuOpen ? ' is-open' : ''}`}>
        <a className="brand" href="#statistics" onClick={() => setMenuOpen(false)}>
          <span className="brand-icon"><BarChart3 size={22} aria-hidden="true" /></span>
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
      <div className="app-main">
        <header className="topbar">
          <div className="topbar-heading">
            <button className="icon-button mobile-menu" type="button" aria-label="页面导航" aria-controls="sidebar"
              aria-expanded={menuOpen && !focusMode} onClick={() => {
                if (focusMode) { setFocusMode(false); setMenuOpen(true); } else setMenuOpen(!menuOpen);
              }}><Menu size={18} aria-hidden="true" /></button>
            <nav className="breadcrumb" aria-label="当前位置">
              <span>{section}</span><ChevronRight size={14} aria-hidden="true" /><strong>{current?.label}</strong>
            </nav>
          </div>
          <div className="toolbar" aria-label="全局视图设置">
            <select className="workbook-control" aria-label="工作表" value={workbookId ?? ''} onChange={(event) => setWorkbookId(event.target.value || null)}>
              <option value="">全部实盘合并</option>
              {workbooks.filter((book) => !book.is_archived).map((book) => <option key={book.id} value={book.id}>{book.name}</option>)}
            </select>
            <div className="track-control" role="group" aria-label="计价单位">
              {(['R', '$'] as const).map((unit) => <button key={unit} type="button" aria-pressed={prefs.unit === unit}
                disabled={controlsDisabled} onClick={() => { if (unit !== prefs.unit) void updatePrefs({ unit }); }}>{unit}</button>)}
            </div>
            <input type="month" aria-label="月份" title="月份（YYYY-MM）" placeholder="YYYY-MM" value={month} onChange={(event) => setMonth(event.target.value)} />
            <input type="date" aria-label="日期" title="日期" value={date} onChange={(event) => setDate(event.target.value)} />
            <button className="icon-button" type="button" aria-label="专注模式" title="专注模式" aria-controls="sidebar"
              aria-pressed={focusMode} onClick={() => setFocusMode(!focusMode)}>
              {focusMode ? <PanelLeftOpen size={17} aria-hidden="true" /> : <PanelLeftClose size={17} aria-hidden="true" />}
            </button>
            <button className="icon-button" type="button" aria-pressed={prefs.zen_mode} aria-label="隐私模式" title="隐私模式"
              disabled={controlsDisabled} onClick={() => void updatePrefs({ zen_mode: !prefs.zen_mode })}>
              {prefs.zen_mode ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
            </button>
            <div className="track-control" role="group" aria-label="界面主题">
              <button type="button" aria-label="亮色主题" title="亮色主题" aria-pressed={prefs.theme === 'light'} disabled={controlsDisabled}
                onClick={() => { if (prefs.theme !== 'light') void updatePrefs({ theme: 'light' }); }}><Sun size={16} aria-hidden="true" /></button>
              <button type="button" aria-label="深色主题" title="深色主题" aria-pressed={prefs.theme === 'dark'} disabled={controlsDisabled}
                onClick={() => { if (prefs.theme !== 'dark') void updatePrefs({ theme: 'dark' }); }}><Moon size={16} aria-hidden="true" /></button>
            </div>
          </div>
        </header>
        {error && <div className="load-error" role="status">{error}<button type="button" onClick={retry} disabled={savingPrefs}>重试</button></div>}
        <main id="page-content" tabIndex={-1} className="page-content">{children}</main>
      </div>
    </div>
  );
}
