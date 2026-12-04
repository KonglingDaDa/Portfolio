import {
  Activity, BookOpenText, Radar, ChartNoAxesCombined, ChartPie,
  History, Layers3, ListOrdered, Settings2, SquarePen,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type PageID = 'statistics' | 'agent' | 'entry' | 'journal' | 'analytics' | 'history' |
  'stocks-overview' | 'stocks-holdings' | 'stocks-performance' | 'stocks-activities' | 'settings';

type NavigationItem = { id: PageID; label: string; icon: LucideIcon };
export const intradayPages: readonly NavigationItem[] = [
  { id: 'statistics', label: '统计总览', icon: ChartNoAxesCombined },
  { id: 'agent', label: '盘面 Agent', icon: Radar },
  { id: 'entry', label: '交易录入', icon: SquarePen },
  { id: 'journal', label: '复盘日志', icon: BookOpenText },
  { id: 'analytics', label: '深度分析', icon: Activity },
  { id: 'history', label: '交易历史', icon: History },
];
export const stockPages: readonly NavigationItem[] = [
  { id: 'stocks-overview', label: '股票总览', icon: ChartPie },
  { id: 'stocks-holdings', label: '持仓明细', icon: Layers3 },
  { id: 'stocks-performance', label: '收益分析', icon: ChartNoAxesCombined },
  { id: 'stocks-activities', label: '交易数据', icon: ListOrdered },
];
export const settingsPage: NavigationItem = { id: 'settings', label: '设置与数据中心', icon: Settings2 };
export const allPages = [...intradayPages, ...stockPages, settingsPage];
