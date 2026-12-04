# Spec Delta

## Purpose

本规格为已平仓交易引入止盈、推盈、推损、止损、推保五档平仓结果。统计总览、复盘日志、交易历史与深度分析统一按此计算胜率与连亏。这能消除手续费造成的保本单误判。

## ADDED Requirements

### Requirement: Five-Option Close Outcome Persistence and Legacy Migration
系统 SHALL 在 `SchemaVersion = 4` 支持已平仓交易保存五档单选平仓结果或空值。系统 MUST 拒绝为未平仓交易写入非空平仓结果。旧版账本与备份恢复时 MUST 保持既有数据零漂移。

#### Scenario: 为已平仓交易录入与修改平仓结果
- **WHEN** 用户在录单、复盘详情或历史编辑中把已平仓单设为「推保」并保存
- **THEN** 接口保存「推保」并递增修订号。刷新后各页面均显示「推保」彩色胶囊。

#### Scenario: 拒绝未平仓单设置平仓结果及回退持仓态清理
- **WHEN** 用户对未平仓单提交非空平仓结果，或把已标记交易改回未平仓
- **THEN** 未平仓单提交非空值返回 `400` 错误。改回未平仓的交易自动清空平仓结果。

#### Scenario: 历史备份恢复与导出无损往返
- **WHEN** 用户导入 `v0.1.0` 备份包，或导出含平仓结果的 `v4` 备份后再恢复
- **THEN** 备份校验通过且历史核算值不变。`v4` 备份中的五档平仓结果完整还原。

### Requirement: Canonical Win-Rate and Streak Classification Across Views
全站统计 MUST 执行单一归类规则：`TAKE_PROFIT` 与 `TRAIL_PROFIT` 算盈利。`STOP_LOSS` 与 `TRAIL_LOSS` 算亏损。`BREAKEVEN` 算平保，MUST 排除在胜率分母与连亏计数之外。未标记单按数值正负归类。净盈亏与期望值 MUST 保留真实金额。

#### Scenario: 推保微亏手续费交易不拉低胜率且不触发连亏违纪
- **WHEN** 当日 3 笔平仓单依次为：`-$100` 止损、`-$3.40` 推保、`+$200` 推盈
- **THEN** 全站均计 `1 胜 / 1 平保 / 1 负` 且胜率为 `50.0%`。净盈亏为 `+$96.60`，最大连亏为 `1`。

#### Scenario: 推盈与推损按显式平仓结果归类胜负
- **WHEN** 用户把上移止损被打掉的微正单标为「推损」，把推保护止盈单标为「推盈」
- **THEN** 前者计入亏损笔数，后者计入盈利笔数。前后端卡片与滚动胜率结果一致。

### Requirement: Close Outcome Filtering and Analytics Attribution
系统 SHALL 在交易历史提供平仓结果筛选框（含五档与未标记）。统计总览归因与深度分析排行榜、交叉矩阵 SHALL 支持按 `CLOSE_OUTCOME` 维度切片并点击下钻。

#### Scenario: 从深度分析按平仓结果维度下钻至交易历史
- **WHEN** 用户在深度分析切换到「平仓结果」维度并点击「推盈」分组
- **THEN** 页面跳转到交易历史并激活「推盈」筛选。列表与汇总条仅统计「推盈」交易。
