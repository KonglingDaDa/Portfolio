import { Activity, ArrowUpRight, CalendarDays } from 'lucide-react';
import { FoundationPage } from '../../components/layout/FoundationPage';
import { useAppShell } from '../../components/layout/AppShellContext';

const metrics = [
  ['净盈亏', '累计净盈亏 · 最大回撤'],
  ['胜率', '去平保 · 单日胜率'],
  ['实际盈亏比', '平均盈利 / 平均亏损'],
  ['盈利因子', '总盈利 / 总亏损'],
];

export function StatisticsPage() {
  const { navigate, date, workbookId } = useAppShell();
  return (
    <FoundationPage label="日内交易 / OVERVIEW" title="统计总览" description="在同一处查看交易表现、守纪对比和待复盘日期。">
      <div className="foundation-label"><span />工程骨架 · 尚未接入交易统计</div>
      <div className="metric-grid">
        {metrics.map(([label, hint]) => <div className="panel metric" key={label}>
          <h2>{label}</h2><p className="metric-value" aria-label="暂无数据">—</p><small>{hint}</small>
        </div>)}
      </div>
      <div className="overview-grid">
        <div className="panel preview-panel">
          <div className="panel-title"><Activity size={18} aria-hidden="true" /><h2>累计收益与回撤</h2></div>
          <div className="chart-space"><span>暂无可展示的交易序列</span></div>
        </div>
        <div className="panel preview-panel">
          <div className="panel-title"><CalendarDays size={18} aria-hidden="true" /><h2>复盘日期</h2></div>
          <p className="review-date">{date}</p>
          <button className="text-button" type="button" onClick={() => navigate('journal', { date, ...(workbookId ? { workbookId } : {}) })}>
            打开复盘日志 <ArrowUpRight size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="panel preview-panel">
        <div className="panel-title"><Activity size={18} aria-hidden="true" /><h2>近 100 单盈亏比</h2></div>
        <div className="chart-space"><span>暂无有效 R 样本</span></div>
      </div>
    </FoundationPage>
  );
}
