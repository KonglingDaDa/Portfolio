# Spec Delta

## Purpose

支撑日内交易的手工极速录入、分批加减仓自动聚合（Flat-to-Flat）、双模盈亏比（R 倍数）高精度核算、多券商 CSV 交割单导入回滚以及全量交易历史双层审计查询。

## ADDED Requirements

### Requirement: Dual-Mode Trade Entry and Flat-to-Flat Aggregation
系统 MUST 支持手工录入单笔或含多次分批加减仓（Scale-in / Scale-out）的交易，将同一账户同一品种从零仓位开仓到仓位归零的过程聚合为 `1` 笔完整 Round-trip Trade（反手过零自动拆分为平旧仓与开新仓两笔），并支持两种盈亏比（R 倍数）录入方式：① 填写初始止损价时自动锁定 `1R` 并计算 `Realized R = Net P&L / 1R`；② 未填止损或快速补单时允许用户直接手工输入净盈亏金额与 `R` 倍数。

#### Scenario: 分批加仓与平仓聚合成单笔交易计算净盈亏与 R
- **WHEN** 用户在 `MES`（乘数 5）录入做多首仓 `2` 手 @ `7000.00`（初始止损 `6990.00`），随后加仓 `2` 手 @ `7004.00`，最后 `4` 手全部平仓 @ `7012.00`（总手续费 `$5.00`）
- **THEN** 系统将其记为 `1` 笔交易（加权入场均价 `7002.00`，毛利 `+$200.00`，净利 `+$195.00`），锁定初始风险分母计算实际 `R` 倍数，且展开行详情可查看全部 3 条原始成交腿

#### Scenario: 快速补录交易直接填写金额与盈亏比
- **WHEN** 用户在快速录单模式填入日期、星期、时间、品种 `NQ`、方向「做多」、净盈亏 `+$900`、盈亏比 `+2.5R` 并粘贴一张截图保存
- **THEN** 交易成功落库并立即计入统计总览盈利曲线与「近 100 单盈亏比统计图」

### Requirement: CME Trading Day Boundary and CSV Batch Import with Rollback
系统 MUST 将原始成交时间戳按 UTC 存储，并对期货品种按美东时间（`America/New_York`，自动处理冬夏令时）18:00 切分所属 `trading_day`；同时提供支持期货月份后缀自动剥离（如 `MNQZ6 -> MNQ`）、内置常见平台（IBKR、TradingView、Tradovate、NinjaTrader）及自定义列映射的 CSV 导入向导，每次导入生成 `import_batch_id` 支持幂等去重与整批一键撤销。

#### Scenario: 导入带月份代码的期货 CSV 并执行整批回滚
- **WHEN** 用户上传含 `MESZ6` 成交记录的 CSV 完成预览导入，随后在交易历史页点击该导入批次的「撤销本次导入」
- **THEN** 导入时系统自动识别 `MESZ6` 归属根品种 `MES`（乘数 5）聚合生成交易，点击撤销后该批次生成的成交与聚合交易被完整清理且不影响手工录入记录
