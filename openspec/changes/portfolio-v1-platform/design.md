# Design

## Context

当前 `Portfolio` 仓库处于新建绿地阶段（仅含需求与参考截图批注文档）。用户已明确拍板全部 13 项产品决策：要求 **Windows 与 macOS 双端本地轻量运行**、高对比度清晰金融图表、复盘日志支持新建多表格页与直接粘贴截图、一键导出 Notion/Markdown、内置 `GC/NQ/ES` 等期货合约乘数并支持自定义品种、同时覆盖日内交易 5 页与股票投资 4 页。

## Goals / Non-Goals

**Goals:**
- 单体低占用跨平台交付：基于 Go 1.24+ `embed` + 纯 Go `modernc.org/sqlite` 实现免 CGO 交叉编译 Windows/macOS 单可执行文件（支持一键唤起独立无边框桌面窗口或封装 Wails 桌面包，同时完美兼容本机 `127.0.0.1:8791` → `127.0.0.3:8791` 开发实测）。
- 账本绝对精确与单真源：所有品种乘数、分批成交聚合、R 倍数、红线判定、FIFO 股票批次统一在 Go 后端经 `shopspring/decimal` 计算并持久化至 `state/ledger.db`（开启 `WAL` 与 `FOREIGN KEYS`），前端零重复口径。
- 模块化零冲突并行开发：通过 `internal/contracts` 与 `frontend/src/contracts` 冻结接口契约，按功能域拆分独立目录供多写手在隔离 `git worktree` 中并发实施。

**Non-Goals:**
- 不接入任何实盘下单 API 或券商交易凭据；
- 不运行后台高频 Tick 行情长连接；
- 不引入重型外部数据库（如 PostgreSQL/MongoDB/Redis）或多租户鉴权。

## Decisions

### 1. 语言与桌面/本地运行双栖架构
- **决定**：采用 **Go 1.24+（标准库 `net/http` 1.22+ 路由 + `embed`）+ `modernc.org/sqlite` + `shopspring/decimal`** 作为后端，**React 19 + TypeScript + Vite + Tailwind CSS** 作为前端；提供 `--desktop` 自动拉起系统独立应用窗口（App Mode）及跨平台 `Makefile` 打包脚本（Windows `amd64/arm64` `.exe`、macOS `arm64/amd64` `.app` 包），同时支持纯 `127.0.0.1:8791` 服务模式。
- **理由**：免 CGO 的纯 Go SQLite 可在 Linux/macOS/Windows 任意机器上一秒交叉编译出双平台原生二进制，常驻内存仅 10～20MB，彻底规避纯 Go 自绘 GUI 无法粘贴截图混排及金融图表卡顿的致命缺陷，也避开 Linux 旧版 WebKitGTK 剪贴板丢失图片的坑。

### 2. SQLite 核心表结构设计（单真源 `state/ledger.db`）
1. `instruments`：`symbol` (PK), `name`, `asset_class` (`FUTURES`/`STOCK`/`ETF`), `root_symbol`, `multiplier` (TEXT decimal), `tick_size` (TEXT decimal), `default_fee_per_unit` (TEXT decimal), `currency`, `is_active`, `created_at`。
2. `app_settings`：键值 JSON 配置（含 6 项个人纪律红线阈值、AI BaseURL/Model、股票板块显隐开关、默认单位 `R/$`、主题偏好）。
3. `workbooks`（复盘日志多表格页）：`id`, `name`, `kind` (`LIVE`/`SIM`/`DRILL`), `include_in_stats` (BOOL), `sort_order`, `is_archived`, `created_at`。
4. `trades`（聚合后单笔交易 Round-trip）：`id`, `workbook_id` (FK), `symbol` (FK), `raw_symbol`, `trading_day` (`YYYY-MM-DD` 按 18:00 ET 切分), `opened_at`, `closed_at`, `weekday`, `direction` (`LONG`/`SHORT`), `trade_style` (`SWING`/`SCALP`), `total_qty`, `avg_entry_price`, `avg_exit_price`, `initial_stop_price`, `target_price`, `multiplier_snapshot`, `gross_pnl`, `total_fees`, `net_pnl`, `initial_risk_1r`, `planned_r`, `realized_r`, `is_manual_r` (BOOL), `mae_price`, `mfe_price`, `mae_r`, `mfe_r`, `market_cycle`, `always_in`, `setup_tags_json`, `mistake_tags_json`, `plan_adherence` (`ON_PLAN`/`PARTIAL`/`OFF_PLAN`/`UNRATED`), `grade` (`A`/`B`/`C`/`F`/`NONE`), `notes_md`, `import_batch_id`。
5. `trade_executions`（分批开平仓原始成交腿）：`id`, `trade_id` (FK CASCADE), `executed_at`, `action` (`BUY`/`SELL`), `qty`, `price`, `fee`, `leg_note`。
6. `daily_reviews`（按交易日 6 章节深度复盘）：`trading_day` + `workbook_id` (UNIQUE), `daily_grade`, `grade_comment`, `executive_summary`, `edge_note`, `danger_note`, `market_phases_json`, `my_chart_attachment_id`, `ref_chart_attachment_id`, `ref_source_title`, `ref_english_text`, `ref_chinese_translation`, `execution_notes_json`, `what_worked_json`, `what_didnt_json`, `lessons_json`, `linked_pattern_ids_json`, `scratchpad_md`, `updated_at`。
7. `pattern_cards`（标准形态/原书战法知识库）：`id`, `title`, `category`, `summary`, `book_name`, `chapter_ref`, `print_page`, `pdf_page`, `is_book_explicit` (BOOL), `attachment_id`, `created_at`。
8. `attachments`（剪贴板贴图与图表资源）：`id`, `filename`, `mime_type`, `rel_path`, `size_bytes`, `sha256`, `created_at`。
9. `import_batches`：`id`, `domain` (`INTRADAY`/`STOCK`), `source_format`, `filename`, `row_count`, `created_at`。
10. `stock_accounts` / `stock_activities` / `stock_quotes` / `stock_position_plans`：支撑股票账户、10 类标准会计流水（含 `net_amount` 与 `split_ratio`）、本地行情缓存及单票止损/目标位计划。

### 3. 前端可视化与组件分工
- **图表引擎**：TradingView `lightweight-charts` 负责双线对比累计盈利曲线、水下回撤图与股票净值对比图；`ECharts`（按需导入核心模块减小包体）负责**近 100 单盈亏比柱线复合图**、月度收益日历热力图、2D 交叉分析矩阵与 MAE/MFE 四象限散点图。
- **富文本与贴图**：支持 Markdown + `Ctrl+V / Cmd+V` 剪贴板图片直传 `POST /api/v1/attachments` 自动插入 `![截图](/api/v1/attachments/<id>)`，导出 Markdown/Notion 时自动替换为包内相对路径 `images/<filename>`。

### 4. 目录结构与并行边界
```text
cmd/portfolio/              # Go 二进制主入口与 embed 静态托管
internal/
  contracts/                # Go API 请求/响应 DTO 与错误码契约（骨架包冻结）
  db/                       # SQLite WAL 初始化、迁移与种子数据（骨架包冻结）
  server/                   # 统一路由挂载与中间件（骨架包冻结）
  settings/                 # [P1] 品种、红线配置、形态卡片库、整包备份恢复
  attachments/              # [P1] 剪贴板贴图上传读取
  ai/                       # [P1] 通用 OpenAI 兼容翻译与复盘总结客户端
  intraday/                 # [P2] 手工/分批录单、Flat-to-Flat 聚合、CSV 导入回滚、历史查询
  analytics/                # [P2] 统计总览、近100单R分布、日历热力、2D交叉矩阵与MAE/MFE
  journal/                  # [P3] 多工作表 CRUD、按单/按日6章节复盘聚合与红线评估
  exporter/                 # [P3] Markdown 笔记包与 Notion CSV+MD .zip 导出器
  stocks/                   # [P3] 股票活动流水、FIFO税批、TWR/IRR收益分析与收盘价刷新
frontend/src/
  contracts/                # TS 强类型接口契约与 API Client（骨架包冻结）
  components/layout/        # 侧栏、顶栏、主题/单位/专注/隐私全局状态（骨架包冻结）
  features/
    statistics/             # [P4] 统计总览页（含近100单盈亏比图）
    entry/                  # [P4] 交易录入与CSV导入向导页
    analytics/              # [P4] 深度分析页
    history/                # [P4] 交易历史审计页
    journal/                # [P5] 复盘日志（多表格页汇总 + 单笔抽屉 + 单日6章节深度复盘）
    stocks/                 # [P6] 股票投资四页（总览/持仓/收益/交易数据）
    settings/               # [P6] 设置与数据中心页（品种/红线/形态库/AI/备份）
```

## Risks / Trade-offs

- **[Risk] 分批加减仓与手工快速补单并存时的口径冲突** → **Mitigation**：当存在 `trade_executions` 明细腿时以明细腿加权结果为准；当用户使用快速补单直接填 `net_pnl` 与 `realized_r` 时置 `is_manual_r = true`，统计引擎统一消费 `trades` 表的标准化定点数列。
- **[Risk] AI 接口未配置或超时影响复盘保存** → **Mitigation**：AI 翻译与诊断完全异步独立于复盘保存接口，设置 25 秒超时与结构化错误提示，绝不阻塞本地落库。
