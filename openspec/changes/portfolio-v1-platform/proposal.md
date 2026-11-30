# Proposal

## Why

交易者在本地复盘美盘期货（主力 `GC`、`NQ`、`ES` 及微型合约）与美股持仓时，现有商业 SaaS（如 TradeZella、Tradervue）按月高价收费且需上传隐私交割单，而通用笔记工具（如纯 Notion/Excel）无法自动按合约乘数核算分批加减仓净盈亏、锁定初始 `1R` 计算近 100 单盈亏比分布，更缺乏交易纪律红线监控与复盘多工作表隔离。本项目构建一套**支持 Windows 与 macOS 双端本地轻量运行、零云端依赖、低内存高响应**的专业双板块交易复盘与投资组合管理平台（`Portfolio — Investment & Trading`）。

## What Changes

- **确立轻量跨平台全栈底座**：采用 `Go 1.24+` + 纯 Go `modernc.org/sqlite`（WAL + 外键）+ `shopspring/decimal` 定点数核算 + `React 19 / TypeScript / Vite / Tailwind` 前端，通过 `go:embed` 编译为单一约 18MB 可执行程序（同时提供 Wails 桌面打包配置以生成 Windows `.exe` 与 macOS `.app` 原生桌面窗口，并支持本地 `127.0.0.1` 服务模式）。
- **落地「日内交易」核心五页闭环（侧边栏置顶）**：
  1. `统计总览`：支持全局 `R / $` 与工作表筛选、4 大核心 KPI、带「剔除违纪与 Scalp 对比虚线」的累计盈利曲线 + 水下回撤副图、**近 100 单盈亏比（R 倍数）专项分布图**、月度守纪/违纪日历热力图；
  2. `交易录入`：极速手动录单（支持分批加减仓、止损自动算 R 与手填 R 双模式、`Ctrl+V` 贴截图）+ 多券商预设/自定义列映射 CSV 导入与批次一键回滚；
  3. `复盘日志`：支持自由新建**多个独立表格页（Workbook Sheets）**防堆积、表格行点击穿透单笔详情、按交易日 6 章节深度复盘（盘面阶段卡、外部参考图文粘贴 + AI 中英双语翻译、6 项纪律红线仪表与 10 日坏习惯复发条、标准形态/原书战法卡片关联、贴图富文本笔记），以及一键导出 **Markdown 笔记包与 Notion 兼容导入包**；
  4. `深度分析`：2D 双维交叉热力矩阵、MAE/MFE 最大浮亏浮盈散点图、时段/持仓时长切片与违纪代价（Tilt Cost）量化；
  5. `交易历史`：Round-trip 交易与底层原始 Executions 双层审计筛选表。
- **落地「股票投资」四页闭环（可按需隐藏）**：`股票总览`、`持仓明细`（含 FIFO 税批与止损/目标位）、`收益分析`（TWR/IRR、月度收益热力图与股息归因）、`交易数据`（10 类标准会计流水与 `net_amount` 零尾差校准 + 免费公开收盘价按需刷新）。
- **落地「设置与数据中心」**：预置 `GC/MGC/NQ/MNQ/ES/MES` 及美股规格并支持自定义品种增删改、自定义个人纪律红线阈值、标准形态/战法图鉴库、通用 OpenAI 兼容 AI 接口配置、自定义数据存储目录与整包 `.zip` 备份恢复。
- **明确本版不做（Non-goals）**：① 物理不接任何实盘自动下单与券商交易密码；② 不在后台常驻跑高频实时 Tick 推送耗费 CPU/内存；③ 不做多用户注册登录权限墙（提供一键金额模糊隐私模式 Zen Mode）；④ 不做代码级量化回测引擎。

## Capabilities

### New Capabilities
- `instrument-and-settings`: 管理期货与美股品种规格单真源（含预设与自定义品种）、个人交易纪律红线规则、标准形态/战法知识卡片库、通用 AI 接口配置及跨机数据备份恢复。
- `intraday-ledger-and-entry`: 提供日内交易手工极速录入、CSV 交割单批量导入与回滚、Flat-to-Flat 分批加减仓聚合、双模 R 倍数定点数核算、CME 18:00 ET 交易日切分及交易历史双层审计查询。
- `journal-workbooks-and-export`: 提供多工作表（Sheets）复盘日志管理、单笔汇总穿透、单日 6 章节结构化深度复盘（含外部图文 AI 翻译、红线仪表、形态卡片关联、剪贴板贴图）及 Markdown / Notion 格式包一键导出。
- `intraday-analytics-and-overview`: 提供统计总览（核心 KPI、守纪对比盈利曲线与回撤图、近 100 单盈亏比统计图、月度复盘日历）及多维深度分析诊断（2D 交叉矩阵、MAE/MFE 散点、违纪成本）。
- `stock-portfolio`: 提供美股与 ETF 中长线投资组合记账、FIFO/均价持仓批次核算、TWR/IRR 收益归因、分红拆股处理与公开收盘价按需刷新。
- `desktop-shell-and-ux`: 提供 Windows 与 macOS 双端轻量本地运行载体、深色专业金融终端与暖白纸感双主题、全局 `R / $` 切换、专注模式与隐私模糊模式。

### Modified Capabilities

## Impact

- 新增 Go 后端工程（`go.mod`、`cmd/portfolio/`、`internal/`）与前端工程（`frontend/`）。
- 更新项目开发与验证入口（`AGENTS.md`、`paseo.json`、`Makefile`、`scripts/verify.sh`）。
- 本地运行时状态统一收敛至 `state/ledger.db` 与 `state/attachments/`（均由 `.gitignore` 排除，不入版本库）。
