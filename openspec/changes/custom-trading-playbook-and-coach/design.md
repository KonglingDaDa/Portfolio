# Design: Universal Custom Trading Playbook, DOCX/Vision Ingestion & Inline Day Chat

## Architecture Overview

本设计坚持软件底座中立普适，策略数据完全由用户本地定义。公开源码不含任何特定个人策略文本或私密书稿切片。新账本首次打开时交易系统配置全空，用户填写并启用后才注入日内 AI 上下文。

### 1. 通用自定义交易系统（`TradingPlaybook`）与隐私边界

- **极简自由结构**：配置存于 `app_settings`（`key = 'trading_playbook'`）。结构仅含开关 `enabled`、可选元信息（`name`、`chart_platform`、`primary_symbols`）、两块自由文本（`core_logic <= 64 KiB`、`review_focus <= 32 KiB`）与两类自定义标签池。用户可在同一文本框内按自身习惯自由分出三条或五条核心逻辑。
- **空白跳过机制**：`playbookconfig.Default()` 返回 `enabled = true` 且所有文本与列表均为空。当 `!p.Enabled` 或 `!playbookconfig.HasContent(p)` 时，`playbookPrompt` 原样返回基础提示词，不追加空标签。
- **接口隔离与原子脱敏**：配置仅注入日内交易 AI 接口，严格排除 `POST /api/v1/ai/audit-stocks`。在 `zen_mode` 及任务中途重试锁存下，`redactPlaybookForZen` 扫描完整数值词元。白名单仅保留无量纲比例（如 `1:2`）、百分比与 R 倍数（如 `2%`、`1.5R`）。周期均线代号（如 `5m`、`EMA20`）、行首序号与计数量词同样保留。其余货币与裸数字一律替换为脱敏占位符，`primary_symbols` 严格校验品种代码正则。

### 2. 流式脱图 `.docx` 导入与多模态识图拆卡

- **流式 `.docx` 解析（`internal/memory/import_docx.go`）**：解析器仅读取 `word/document.xml` 并跳过 `word/media/*` 图片流。强制校验上传体积 `<= 160 MiB`、解压 XML `<= 32 MiB`、表格 `<= 32` 列 `2000` 行及输出 Markdown `<= 4 MiB`。读取器与循环全程检查 `ctx.Err()`，切片复用 `content_sha256` 幂等入库。
- **识图拆卡（`internal/ai/vision.go`）**：当 `attachment_id` 非空时，后端校验本地图片附件（`<= 10 MiB`）并发送多模态请求。开启 `zen_mode` 时在外发前直接返回 `400 INVALID_REQUEST` 拦截原图。

### 3. 复盘日视图内嵌多轮追问（`Day Free Chat`）

- **零表变更持久化**：对话复用 `ai_runs`（`scope = 'DAY_CHAT'`），按 `(workbook_id, trading_day, zen_redacted)` 隔离普通与隐私线程。`GET /api/v1/ai/day-chat` 按时间正序返回最新 100 轮记录。
- **稳定前缀组装**：`POST /api/v1/ai/day-chat` 遵守 `DB writer -> taskPrivacy` 锁序。请求固定携带当日成交证据、最新复盘摘要与最近 10 轮无思考链问答。末尾再附带最多 4 条实时检索的 `BOOK_NOTE` 切片。
- **内嵌非抽屉交互**：`DayFreeChatCard` 内嵌于 `DayView` 第 `05` 与 `06` 章之间。切换工作表、日期或隐私模式时立即清空未发送草稿。
