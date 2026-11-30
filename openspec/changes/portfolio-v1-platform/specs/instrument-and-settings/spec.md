# Spec Delta

## Purpose

提供全系统唯一的交易品种合约规格真源（预设期货与美股 + 自定义品种管理）、个人交易纪律红线阈值配置、标准形态与原书战法卡片库管理、通用 AI 接口配置以及本地数据目录与整包备份恢复能力。

## ADDED Requirements

### Requirement: Instrument Specification Single Source of Truth
系统 MUST 在 SQLite `instruments` 表中维护所有期货与股票品种规格，默认预置 `GC`（乘数 100, Tick 0.10）、`MGC`（乘数 10, Tick 0.10）、`NQ`（乘数 20, Tick 0.25）、`MNQ`（乘数 2, Tick 0.25）、`ES`（乘数 50, Tick 0.25）、`MES`（乘数 5, Tick 0.25）及常见美股/ETF（乘数 1, Tick 0.01），并允许用户新增、编辑和停用自定义品种。前后端任何盈亏计算均 MUST 读取品种表而非硬编码乘数。

#### Scenario: 添加自定义品种并用于交易核算
- **WHEN** 用户在设置页新增自定义期货品种 `CL`（原油，乘数 `1000`，Tick Size `0.01`，默认单边手续费 `2.50`）并录入一笔做多 `1` 手、开仓 `70.00`、平仓 `70.50` 的交易
- **THEN** 系统自动查表按乘数 `1000` 算出毛盈亏 `+$500.00`、扣除双边手续费 `$5.00` 后净盈亏为 `+$495.00`

#### Scenario: 修改品种规格不破坏历史已落账交易
- **WHEN** 用户修改已有品种的默认手续费或乘数
- **THEN** 新录入交易采用新参数，而历史已保存交易保留入库时的 `multiplier_snapshot` 净盈亏不变

### Requirement: Customizable Discipline Red-Line Rules and Pattern Library
系统 SHALL 支持用户在设置页配置并开关 6 类个人交易纪律红线阈值（当日最深净亏上限、单笔最大亏损上限、最大持仓手数、盈利峰值回撤停手比例、最大连续亏损笔数、单日最大交易笔数），并支持增删改「标准形态 / 原书战法卡片」（含标题、分类、规则要点、原书章节与印刷/PDF 双页码、示例截图）。

#### Scenario: 自定义单日交易笔数红线触发违纪标记
- **WHEN** 用户将「单日最大交易笔数」红线设为 `5` 笔，并在同一交易日录入了第 `6` 笔交易
- **THEN** 当日行为纪律面板的交易笔数仪表显示 `6 / 5` 越线红灯，并将当日建议纪律评级标记为 `F`

### Requirement: Generic AI Provider Settings and Full ZIP Backup
系统 SHALL 提供通用 OpenAI 兼容接口配置（Base URL、API Key、模型名称，密钥仅加密或受限存于本地环境/配置而不回显明文），未配置 AI 时全部本地记账与统计功能 MUST 100% 正常可用；同时支持一键将 `ledger.db` 与 `attachments/` 打包导出为 `.zip` 备份包及从备份包恢复，并支持通过环境变量或配置指定自定义数据存储文件夹以配合网盘跨 Windows/Mac 共享。

#### Scenario: 一键导出整包备份与恢复校验
- **WHEN** 用户点击「导出完整数据备份」按钮
- **THEN** 系统生成包含一致性 SQLite 快照与全部本地复盘截图的 `.zip` 压缩包供下载保存
