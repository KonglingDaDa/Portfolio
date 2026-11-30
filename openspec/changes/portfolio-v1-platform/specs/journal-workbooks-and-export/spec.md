# Spec Delta

## Purpose

提供复盘日志的多表格页（Workbook Sheets）分组管理、单笔记录表点击穿透详情、单日 6 章节深度复盘（含外部图文 AI 双语翻译、纪律红线仪表、形态卡片关联、剪贴板贴图）以及一键导出 Markdown 与 Notion 兼容格式包能力。

## ADDED Requirements

### Requirement: Multi-Sheet Journal Workbooks and Summary Drill-Down
系统 MUST 允许用户在「复盘日志」中自由新建、重命名、排序和归档多个独立表格页（Workbook Sheets，如按月份、专项策略或实盘/模拟盘分表），禁止将所有记录强制堆在同一列表。每个表格页提供结构化汇总大表（含日期、星期、时间、品种、方向、Setup、净盈亏、盈亏比 R、纪律评级、截图标记与笔记摘要），点击任意行 SHALL 打开该笔交易的完整图文复盘详情，并支持切换至「按交易日深度复盘」视图。

#### Scenario: 新建专项复盘表格页并录入带贴图的复盘记录
- **WHEN** 用户点击「+ 新建表格页」创建名为《GC 开盘突破专练》的工作表，在其中新增一笔交易并在笔记区按 `Ctrl+V`（Mac `Cmd+V`）粘贴剪贴板截图
- **THEN** 截图自动持久化保存至本地 `state/attachments/` 并即时渲染在笔记中，该记录归属于《GC 开盘突破专练》表格页且汇总表点击该行可直接回看完整图文

### Requirement: Six-Section Daily Deep Review with AI Translation and Discipline Tracking
在按日深度复盘视图中，系统 SHALL 提供清晰的 6 章节结构（`01 当天总览与盘面阶段卡`、`02 关键交易与外部参考图对照`、`03 交易执行评级`、`04 行为纪律 6 项红线仪表与近 10 日错误复发条`、`05 复盘结论与标准形态/原书卡片引用`、`06 随手记`），并提供通用「外部参考英文解说粘贴 + 一键 AI 中文翻译（保留价格行为关键英文术语对照）」面板。

#### Scenario: 粘贴外部英文盘后解说执行 AI 双语对照翻译
- **WHEN** 用户在当日复盘页粘贴外部参考复盘图与英文解说段落，点击「AI 中文翻译」
- **THEN** 系统调用已配置的 AI 接口生成中文段落并与英文原文并列展示（支持「中文 / English / 双语对照」切换），若未配置 AI 或调用失败则显式提示原因且不丢失已粘贴原文

### Requirement: Markdown and Notion Package Export
系统 MUST 支持将任意单个复盘表格页或单篇复盘记录一键导出为本地标准 Markdown 文件包（含 YAML Frontmatter 属性头、正文 Markdown 与相对路径 `images/` 截图文件夹）以及可直接通过 Notion `Import` 导入还原数据库属性与页面正文的 `.zip` 格式包（CSV 属性索引 + Markdown 页面 + 图片资源）。

#### Scenario: 导出复盘表格页为 Notion 兼容包
- **WHEN** 用户在某复盘表格页右上角点击「导出 Notion / Markdown」
- **THEN** 系统生成包含标准属性列 CSV（日期、星期、品种、方向、净盈亏、盈亏比 R、标签）与对应图文 `.md` 及 `images/` 目录的压缩包，解压后在本地 Markdown 阅读器与 Notion 导入中图文及字段完整无损
