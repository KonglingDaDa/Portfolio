import { FoundationPage } from '../../components/layout/FoundationPage';

export function StockOverviewPage() {
  return <FoundationPage label="股票投资 / PORTFOLIO" title="股票总览" description="集中查看净值、现金与标的分布。" />;
}
export function StockHoldingsPage() {
  return <FoundationPage label="股票投资 / HOLDINGS" title="持仓明细" description="查看未平仓、已清仓与 FIFO 成本批次。" />;
}
export function StockPerformancePage() {
  return <FoundationPage label="股票投资 / PERFORMANCE" title="收益分析" description="查看收益率、月度回报和收益来源。" />;
}
export function StockActivitiesPage() {
  return <FoundationPage label="股票投资 / ACTIVITIES" title="交易数据" description="记录股票账户流水，核对实际现金变动。" />;
}
