# Design: Journal AI, Hybrid Memory, Pluggable Jev & Adaptive Dossier Architecture

## Context

本项目基于 `Go 1.24+`（`CGO_ENABLED=0` 跨平台单二进制）、`modernc.org/sqlite`（WAL + `STRICT` 表）、`shopspring/decimal` 定点数引擎与 `React 19 + TypeScript + Vite`。所有跨模块数据结构以 `internal/contracts` 为唯一真源并通过 `go run ./internal/contracts/cmd/gen-types` 生成 `frontend/src/contracts/types.ts`。

## Architecture & Core Decisions

### 1. Additive `SchemaVersion = 3` & Zero-Drift Backup/Restore
`internal/settings/restore.go` 通过逐对象比对 `sqlite_schema` DDL 校验备份完整性。为彻底避免 `ALTER TABLE` 导致的 SQL 文本格式漂移，`SchemaVersion = 3` 延续 `v2` 的**纯增补 `STRICT` 扩展表模式**（包裹于 `-- schema v3: ... -- end schema v3: ...`）：
- `trade_review_meta`：按 `trade_id` 1:1 存储 `revision`、`lesson_summary_md`（经验总结，原 `trades.notes_md` 保持为交易心得并守护 `<!-- entry-checklist -->` 尾段）、`signal_bar_quality`、`entry_order_type`、`open_type`、`ref_aligned`。
- `daily_review_meta`：按 `(workbook_id, trading_day)` 1:1 存储 `revision`、结构化 `worked_items_json` / `didnt_items_json`（同时向旧 `what_worked_json` / `what_didnt_json` 同步标题以兼容旧导出读取）、`reflection_prompts_json` 与 `ai_provenance_json`。
- `ai_runs`：持久化每次 AI 诊断/辅助运行记录（含 `evidence_hash`、`zen_redacted`、`output_json`），支持切日期与刷新恢复。
- `memory_entries`：存储原书笔记切片（`BOOK_NOTE`）、已确认情景复盘（`EPISODE`）、带 `workbook_id` 隔离 `topic_key` 的周期习惯画像（`HABIT_TREND`）与宏观事件缓存（`MACRO_EVENT`），含预分词 `cjk_tokens` 与可选 `embedding_blob`（记录 `embedding_model`、`embedding_dims`、`content_sha256`）。
- **派生全文索引隔离**：`FTS5` 倒排索引存于独立派生库 `state/.search-fts.db`（不进入便携备份 ZIP，不在 `ledger.db` 生成非 `STRICT` 影子表；启动、写入与备份恢复后自动同步/毫秒级重建）。

### 2. Optimistic Concurrency & Narrow Review `PATCH`
- 单笔复盘新增 `PATCH /api/v1/intraday/trades/{id}/review`：仅更新复盘标签、评级、心得与经验总结，绝不删除或重建 `trade_executions` 与 `trade_attachments`；当传入 `expected_revision` 与当前 `revision` 不一致时返回 `409 Conflict`（`CodeConflict`）。
- 全量 `PUT /intraday/trades/{id}` 与 `PUT /journal/workbooks/{id}/days/{day}` 同步支持 `expected_revision` 冲突校验。

### 3. Three-Stage Pipeline: Go Deterministic Engine → Pluggable Jev → Main LLM
1. **Stage 1（Go 确定性核算与双路历史召回）**：
   - `shopspring/decimal` 核算当日最深累计净亏 `DeepestNetLoss`、6 项红线精确触发值、基于加仓前持仓成本的真「亏损加仓」、平仓至下笔开仓 `<60s` 的冲动反手、确定性关键单标记（`is_key_trade` + `key_trade_reasons`）。
   - SQL 聚合近 5 个交易日总览、近 20 个交易日执行等级与红线趋势、近 14 个交易日 `Trading Lessons` 立规矩 vs 今日是否违背对账单。
   - 混合检索召回相似历史关键交易与 `pattern_cards` / `BOOK_NOTE`（无 Embedding 时走中文二元+词法 `FTS5` + SQL 多维结构匹配，100% 独立可用；有 Embedding 时叠加余弦 `RRF(k=60)`）。
2. **Stage 2（可插拔 TypeSafe Jev `POST /v1/systemone`）**：
   - 独立客户端：未配置时直接返回规则/RRF 排序；已配置时单次并发执行 `Choice` + 伴随 `Noul` 标准词库打标、候选片段相关性与防注入筛查、记忆入库价值判断；网关失败显式标记降级原因。
3. **Stage 3（主模型并发分章成稿 + 双端隐私核验）**：
   - `zen_mode == true` 时，服务端构建不含美元金额、价格、手数的纯比率/R 倍数脱敏外发包；输出中的金额/R 值统一核对 `EvidencePack` 并包裹 `⟦$:...⟧` / `⟦R:...⟧` 供前端渲染为可打码跳转芯片。
   - 支持分章请求（`OVERVIEW_CONCLUSION`、`EXECUTION_DISCIPLINE`、`KEY_TRADES`）与全量请求兼容。

### 4. Controlled Financial Context (Macro Calendar + SSRF-Safe Time-Locked Fetch)
- `internal/macrocal` 内置美股核心宏观事件表（FOMC、CPI、NFP、PCE、四巫日），零网络即可在复盘日顶部标记宏观风险日。
- 外部抓取与搜索使用独立 `http.Client`：自定义 `DialContext` 实时解析并拒绝回环（`127.0.0.0/8`、`::1`）、私网（RFC1918/RFC4193）、链路本地与云元数据 IP，禁止携带模型 API Key 重定向，按 `America/New_York` 交易时段收盘时间戳锁定历史查询上限；遇 `401/403` 付费墙显式提示用户粘贴文本。

## Parallel Disjoint File Ownership Plan

- **W0（Foundation Freeze, `GPT-6 Astra`）**：`internal/db/**`, `internal/settings/{backup.go,restore.go,backup_test.go}`, `internal/contracts/**`, `frontend/src/contracts/**`
- **W1（Memory & Exporter, `GPT-6 Astra`）**：`internal/memory/**`, `internal/exporter/**`
- **W2（Intraday & Journal Backend, `GPT-6 Astra`）**：`internal/intraday/**`, `internal/journal/**`
- **W3（AI Gateway, Privacy, Jev & Search Transport, `GPT-6 Astra`）**：`internal/ai/**`
- **W4（AI Coach Prompts, Heuristics & Macro Calendar, `Gemini 4 Carbon`）**：`internal/aicoach/**`, `internal/macrocal/**`
- **W5（History Adaptive Dossier & Journal Review/AI UX, `Frontend · Opus 5.5`）**：`frontend/src/components/layout/AppLayout.tsx`, `frontend/src/styles.css`, `frontend/src/components/trade/**`, `frontend/src/features/history/**`, `frontend/src/features/journal/**`
- **W6（Settings AI/Memory Panel & Entry/Analytics/Stocks AI UX, `Frontend · Opus 5.5`）**：`frontend/src/features/settings/**`, `frontend/src/features/entry/**`, `frontend/src/features/analytics/**`, `frontend/src/features/stocks/**`
- **W7（Router Wiring, T10 E2E Suite & Independent HardReview, `GPT-6 Astra`）**：`internal/server/router.go`, `frontend/src/features/regression/hardreview-r1.mjs`
