import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import {
  ArrowDownRight, ArrowUpRight, CalendarDays, CornerDownLeft, Eye, EyeOff, History, Loader2, Moon,
  PanelLeftClose, PanelLeftOpen, Plus, Scale, Search, Sun,
} from 'lucide-react';
import { api } from '../../contracts/api';
import type { Trade } from '../../contracts/types';
import { isValidDate, todayET, useAppShell } from './AppShellContext';
import type { NavigateOptions } from './AppShellContext';
import { formatMoney } from './formatMoney';
import { intradayPages, settingsPage, stockPages } from './navigation';
import type { PageID } from './navigation';

/*
 * Cmd/Ctrl+K command palette: a native modal <dialog closedby="any"> holding an ARIA combobox.
 * Four kinds of commands — page jumps, display modes, date jumps and live trade search — share one
 * keyboard model: ↑/↓ select, Enter runs, Shift+Enter runs the secondary action.
 */

type GroupID = 'date' | 'trades' | 'pages' | 'modes';
const GROUPS: readonly { id: GroupID; label: string }[] = [
  { id: 'date', label: '日期直达' },
  { id: 'trades', label: '交易检索' },
  { id: 'pages', label: '页面跳转' },
  { id: 'modes', label: '模式与操作' },
];

interface Command {
  id: string;
  group: GroupID;
  /** Searchable words (label, aliases, pinyin initials). Date and trade results are never filtered. */
  text: string;
  title: ReactNode;
  hint?: string;
  icon: ReactNode;
  disabled?: boolean;
  run: () => void;
  /** Shift+Enter / Shift+click. */
  alt?: { label: string; run: () => void };
}

const PAGE_WORDS: Record<PageID, string> = {
  statistics: 'statistics stats overview dashboard tjzl 统计 总览 首页 收益曲线 日历',
  agent: 'agent chart pmagent 盘面 读图 两阶段 决策树 等待收盘 增量',
  entry: 'entry new trade jylr 录入 新建 记一笔 导入 csv',
  journal: 'journal review fprz 复盘 日志 工作表',
  analytics: 'analytics analysis sdfx 深度 分析 热力',
  history: 'history trades jyls 交易历史 流水 明细',
  'stocks-overview': 'stocks overview gpzl 股票 总览',
  'stocks-holdings': 'stocks holdings positions cczm 持仓 明细',
  'stocks-performance': 'stocks performance syfx 收益 分析',
  'stocks-activities': 'stocks activities ledger jysj 交易数据 流水',
  settings: 'settings sz 设置 数据中心 品种 红线 备份 恢复 ai',
};
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const etTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const pad2 = (value: string) => value.padStart(2, '0');
const weekdayOf = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()] ?? '';

/** `2026-11-25`, `20261125`, `11-25`, `11/25`, `11月25日`, `today` / `今天`. A bare month-day never lands in the future. */
export function parseDayQuery(raw: string, today: string): string | null {
  const query = raw.trim().toLowerCase();
  if (query === 'today' || query === '今天' || query === 'jt') return today;
  const text = query.replace(/[./年月]/g, '-').replace(/日$/, '');
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (full) {
    const day = `${full[1] ?? ''}-${pad2(full[2] ?? '')}-${pad2(full[3] ?? '')}`;
    return isValidDate(day) ? day : null;
  }
  const short = /^(\d{1,2})-(\d{1,2})$/.exec(text);
  if (!short) return null;
  const year = Number(today.slice(0, 4));
  const monthDay = `${pad2(short[1] ?? '')}-${pad2(short[2] ?? '')}`;
  const candidate = `${year}-${monthDay}`;
  const day = candidate > today ? `${year - 1}-${monthDay}` : candidate;
  return isValidDate(day) ? day : null;
}

/** Plain decimal rounded half away from zero to cents, without floating point (ledger amounts). */
function toCents(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return value;
  const fraction = (match[3] ?? '').padEnd(3, '0');
  let units = BigInt(`${match[2] ?? '0'}${fraction.slice(0, 2)}`);
  if (Number(fraction[2]) >= 5) units += 1n;
  const digits = units.toString().padStart(3, '0');
  return `${match[1] && units !== 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function signedMoney(value: string) {
  const rounded = toCents(value);
  const text = formatMoney(rounded, false);
  return /^-|^0\.00$/.test(rounded) ? text : `+${text}`;
}

/** R multiples are risk units, not money; shown in privacy mode too (as everywhere else). */
function rMultiple(value: string | null) {
  if (value == null) return '—R';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—R';
  const positive = n > 0 ? '+' : '';
  return `${n < 0 ? '−' : positive}${Math.abs(n).toFixed(2)}R`;
}

function tone(value: string | null) {
  if (value == null || /^-?0*(\.0*)?$/.test(value)) return 'cmdk-flat';
  return value.startsWith('-') ? 'cmdk-neg' : 'cmdk-pos';
}

interface SearchResult { query: string; trades: Trade[]; error: string | null }

/**
 * Debounced live search over the trade ledger (symbol, setup, mistake tags, notes). Only the result for
 * the current query counts, so typing never shows stale rows and needs no reset effect.
 */
function useTradeSearch(query: string, enabled: boolean, workbookId: string | null) {
  const [result, setResult] = useState<SearchResult | null>(null);
  const q = query.trim();
  const active = enabled && q !== '';
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api.getHistory({ q, limit: 8, ...(workbookId ? { workbook_id: workbookId } : {}) }, controller.signal).then((page) => {
        if (!controller.signal.aborted) setResult({ query: q, trades: page.trades, error: null });
      }, (error: unknown) => {
        if (!controller.signal.aborted) setResult({ query: q, trades: [], error: error instanceof Error ? error.message : '未知错误' });
      });
    }, 180);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [q, active, workbookId]);
  const current = active && result?.query === q ? result : null;
  return { trades: current?.trades ?? NO_TRADES, error: current?.error ?? null, loading: active && current === null };
}
const NO_TRADES: Trade[] = [];

function TradeTitle({ trade, zen }: { trade: Trade; zen: boolean }) {
  const long = trade.direction === 'LONG';
  return <span className="cmdk-trade">
    <span className={`cmdk-dir ${long ? 'cmdk-pos' : 'cmdk-neg'}`}>{long ? <ArrowUpRight size={13} aria-hidden="true" /> : <ArrowDownRight size={13} aria-hidden="true" />}{long ? '多' : '空'}</span>
    <b>{trade.symbol}</b>
    <span className="cmdk-quiet">{trade.trading_day} {WEEKDAYS[trade.weekday] ?? ''} {etTime.format(new Date(trade.opened_at))}</span>
    <span className={tone(trade.realized_r)}>{rMultiple(trade.realized_r)}</span>
    {/* Privacy mode drops the amount entirely: symbol, side, R and date only. */}
    {!zen && <span className={tone(trade.net_pnl)}>{signedMoney(trade.net_pnl)}</span>}
  </span>;
}

const supportsClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; });

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      element.querySelector<HTMLInputElement>('input[role="combobox"]')?.focus();
    }
    if (!open && element.open) element.close();
  }, [open]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const handleClose = () => closeRef.current();
    element.addEventListener('close', handleClose);
    // Light-dismiss fallback where `closedby` is unsupported: press and release both outside the box.
    let pressedOutside = false;
    const outside = (event: PointerEvent) => {
      const rect = element.getBoundingClientRect();
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
    };
    const down = (event: PointerEvent) => { pressedOutside = outside(event); };
    const up = (event: PointerEvent) => { if (pressedOutside && outside(event)) element.close(); };
    if (!supportsClosedBy) {
      element.addEventListener('pointerdown', down);
      element.addEventListener('pointerup', up);
    }
    return () => {
      element.removeEventListener('close', handleClose);
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointerup', up);
    };
  }, []);

  const finish = (action: () => void) => {
    dialog.current?.close();
    // Run after the dialog has left the top layer so page view transitions snapshot the page, not the palette.
    requestAnimationFrame(action);
  };

  return <dialog ref={dialog} className="cmdk" aria-label="命令面板" {...({ closedby: 'any' } as Record<string, string>)}>
    {open && <PaletteBody onRun={finish} />}
  </dialog>;
}

function PaletteBody({ onRun }: { onRun: (action: () => void) => void }) {
  const { navigate, prefs, prefsReady, savingPrefs, updatePrefs, focusMode, setFocusMode, workbookId } = useAppShell();
  const listId = useId();
  const titleId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const today = todayET();
  const day = parseDayQuery(query, today);
  const search = useTradeSearch(query, day === null, workbookId);
  const zen = prefs.zen_mode;

  const commands = useMemo(() => {
    const go = (page: PageID, options?: NavigateOptions) => () => navigate(page, options);
    const prefsBusy = !prefsReady || savingPrefs;
    const out: Command[] = [];
    if (day) {
      const label = `${day} ${weekdayOf(day)}`;
      out.push(
        { id: 'date-journal', group: 'date', text: '', icon: <CalendarDays size={16} aria-hidden="true" />,
          title: <>打开 <b>{label}</b> 单日深度复盘</>, hint: 'Shift+Enter 看当日交易流水',
          run: go('journal', { date: day, params: { jview: 'day' } }), alt: { label: '流水', run: go('history', { params: { from: day, to: day } }) } },
        { id: 'date-history', group: 'date', text: '', icon: <History size={16} aria-hidden="true" />,
          title: <>在交易历史查看 <b>{label}</b> 的流水</>, run: go('history', { params: { from: day, to: day } }) },
      );
    }
    const q = query.trim();
    for (const trade of search.trades) {
      out.push({
        id: `trade-${trade.id}`, group: 'trades', text: '', icon: <Search size={16} aria-hidden="true" />,
        title: <TradeTitle trade={trade} zen={zen} />,
        hint: [trade.setup_tags.slice(0, 3).join(' · ') || '未填 Setup', trade.market_cycle].filter(Boolean).join(' · '),
        run: go('history', { params: { expand: trade.id } }),
        alt: { label: '复盘定位', run: go('journal', { date: trade.trading_day, workbookId: trade.workbook_id, params: { jview: 'day', trade: trade.id } }) },
      });
    }
    if (q && !day) {
      out.push({ id: 'search-history', group: 'trades', text: '', icon: <History size={16} aria-hidden="true" />,
        title: <>在交易历史中搜索 “<b>{q}</b>”</>, run: go('history', { params: { q } }) });
    }
    const pages = [...intradayPages, ...(prefs.show_stocks_section ? stockPages : []), settingsPage];
    for (const page of pages) {
      const Icon = page.icon;
      out.push({ id: `page-${page.id}`, group: 'pages', text: `${page.label} ${PAGE_WORDS[page.id]}`, icon: <Icon size={16} aria-hidden="true" />,
        title: page.label, hint: `#${page.id}`, run: go(page.id) });
    }
    const otherUnit = prefs.unit === 'R' ? '$' : 'R';
    const dark = prefs.theme === 'dark';
    out.push(
      { id: 'new-trade', group: 'modes', text: '新建交易 录入 记一笔 new trade xjjy', icon: <Plus size={16} aria-hidden="true" />,
        title: '新建一笔交易', hint: '交易录入', run: go('entry') },
      { id: 'today', group: 'modes', text: '今天 复盘 today review jt', icon: <CalendarDays size={16} aria-hidden="true" />,
        title: `打开今天（${today}）的复盘`, run: go('journal', { date: today, params: { jview: 'day' } }) },
      { id: 'unit', group: 'modes', text: `计价单位 unit R 美元 dollar 切换 jjdw ${otherUnit}`, icon: <Scale size={16} aria-hidden="true" />, disabled: prefsBusy,
        title: `计价单位切换为 ${otherUnit}`, hint: `当前 ${prefs.unit}`, run: () => void updatePrefs({ unit: otherUnit }) },
      { id: 'theme', group: 'modes', text: `主题 theme 亮色 深色 dark light 夜间 zt`, icon: dark ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />, disabled: prefsBusy,
        title: dark ? '切换到亮色主题' : '切换到深色主题', run: () => void updatePrefs({ theme: dark ? 'light' : 'dark' }) },
      { id: 'focus', group: 'modes', text: '专注模式 focus 侧栏 sidebar zzms', icon: focusMode ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />,
        title: focusMode ? '退出专注模式（显示侧栏）' : '进入专注模式（隐藏侧栏）', hint: 'Ctrl+Shift+\\', run: () => setFocusMode(!focusMode) },
      { id: 'privacy', group: 'modes', text: '隐私模式 privacy 金额 隐藏 显示 zen ysms', icon: zen ? <Eye size={16} aria-hidden="true" /> : <EyeOff size={16} aria-hidden="true" />, disabled: prefsBusy,
        title: zen ? '关闭隐私模式（显示金额）' : '开启隐私模式（隐藏金额）', run: () => void updatePrefs({ zen_mode: !zen }) },
    );
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const visible = out.filter((command) => command.text === '' || terms.every((term) => command.text.toLowerCase().includes(term)));
    return GROUPS.flatMap((group) => visible.filter((command) => command.group === group.id));
  }, [day, query, search.trades, zen, today, prefs, prefsReady, savingPrefs, focusMode, navigate, updatePrefs, setFocusMode]);

  const current = Math.min(active, Math.max(0, commands.length - 1));

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const execute = (command: Command | undefined, alt: boolean) => {
    if (!command || command.disabled) return;
    onRun(alt && command.alt ? command.alt.run : command.run);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const count = commands.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (count) setActive((current + (event.key === 'ArrowDown' ? 1 : -1) + count) % count);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      execute(commands[current], event.shiftKey);
    }
  };

  return <div className="cmdk-body">
    <h1 id={titleId} className="shell-sr-only">命令面板</h1>
    <div className="cmdk-search">
      <Search size={18} aria-hidden="true" />
      <input role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-labelledby={titleId}
        aria-activedescendant={commands.length ? `${listId}-${current}` : undefined}
        placeholder="跳转页面、输入日期 11-25、搜索品种 / Setup / 笔记…" value={query} autoComplete="off" spellCheck={false}
        onChange={(event) => { setQuery(event.target.value); setActive(0); }} onKeyDown={onKeyDown} />
      {search.loading && <Loader2 className="cmdk-spin" size={16} aria-hidden="true" />}
      <kbd>Esc</kbd>
    </div>
    <div ref={list} id={listId} role="listbox" aria-label="命令结果" className="cmdk-list">
      {GROUPS.map((group) => {
        const items = commands.filter((command) => command.group === group.id);
        if (items.length === 0) return null;
        return <fieldset key={group.id} className="cmdk-group">
          <legend className="cmdk-group-label">{group.label}</legend>
          {items.map((command) => {
            const position = commands.indexOf(command);
            const selected = position === current;
            // Active-descendant combobox: focus stays in the input; options are reachable by pointer and arrow keys.
            return <div key={command.id} id={`${listId}-${position}`} data-index={position} role="option" aria-selected={selected} tabIndex={-1}
              aria-disabled={command.disabled || undefined} className="cmdk-item"
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => { if (!selected) setActive(position); }} onClick={(event) => execute(command, event.shiftKey)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); execute(command, event.shiftKey); } }}>
              <span className="cmdk-icon">{command.icon}</span>
              <span className="cmdk-main">
                <span className="cmdk-title">{command.title}</span>
                {command.hint && <small>{command.hint}</small>}
              </span>
              {selected && <span className="cmdk-keys" aria-hidden="true">
                {command.alt && <kbd>⇧↵ {command.alt.label}</kbd>}<kbd><CornerDownLeft size={12} />{command.group === 'trades' && command.alt ? ' 历史展开' : ''}</kbd>
              </span>}
            </div>;
          })}
        </fieldset>;
      })}
      {commands.length === 0 && <p className="cmdk-empty">没有匹配的命令。试试输入日期 <b>11-25</b>、品种 <b>MES</b> 或页面名。</p>}
      {search.error && <p className="cmdk-empty cmdk-neg">交易检索失败：{search.error}</p>}
    </div>
    <footer className="cmdk-foot" aria-hidden="true">
      <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>↵</kbd> 执行</span><span><kbd>⇧</kbd><kbd>↵</kbd> 备选动作</span><span><kbd>Esc</kbd> 关闭</span>
      <span className="cmdk-foot-scope">{workbookId ? '交易检索：当前工作表' : '交易检索：全部工作表'}{zen ? ' · 隐私模式不显示金额' : ''}</span>
    </footer>
  </div>;
}
