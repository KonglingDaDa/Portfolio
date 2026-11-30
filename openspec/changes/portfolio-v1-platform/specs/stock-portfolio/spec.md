# Spec Delta

## Purpose

提供独立于日内期货账本的美股与 ETF 投资组合管理四页模块（股票总览、持仓明细、收益分析、交易数据），实现严谨的会计流水核算、FIFO 成本批次追踪与按需收盘价刷新。

## ADDED Requirements

### Requirement: Stock Activities Ledger and Exact Cash Reconciliation
「交易数据」页 MUST 支持记录 `BUY`、`SELL`、`DIVIDEND`、`DRIP`、`SPLIT`、`DEPOSIT`、`WITHDRAWAL`、`FEE`、`TAX` 等标准化股票账户活动及 CSV 导入；系统 MUST 以流水记录的实收实付净额 `net_amount` 核算账户现金余额以消除单价乘数量四舍五入尾差，并在发生 `SPLIT`（拆股/合股）时按比例无损调整历史未平仓批次的股数与单位成本。

#### Scenario: 录入美股买入、拆股与分红后核对持仓及现金
- **WHEN** 用户入金 `$10,000`，买入 `10` 股某美股花费净额 `$2,005.00`，随后录入 `2:1` 拆股事件与税后现金股息 `$20.00`
- **THEN** 账户可用现金精确显示为 `$8,015.00`，当前持仓数量自动更新为 `20` 股、总持仓成本保持 `$2,005.00`（均价 `$100.25`）

### Requirement: Stock Overview, FIFO Holdings, and Performance Analytics
系统 SHALL 提供 `股票总览`（总净值、市值与现金占比、净值对比 `SPY/QQQ` 曲线、单标的超 `15%` 仓位集中度提示）、`持仓明细`（当前持仓 Open / 已清仓 Closed 切换、FIFO 税批抽屉、计划止损位与目标位距离百分比）与 `收益分析`（剔除外部出入金干扰的时间加权收益率 TWR、月度收益热力图与资本利得/股息归因），并支持点击按钮从免费公开数据源刷新最新收盘价及离线手动改价。

#### Scenario: 离线环境下手动更新股票现价查看浮动盈亏
- **WHEN** 用户处于无外网环境并在「持仓明细」手动更新某持仓股的当前现价
- **THEN** 系统立即将新现价写入本地 `quotes` 缓存表并实时刷新总市值、浮动盈亏百分比及止损/目标位距离，不报网络崩溃错误
