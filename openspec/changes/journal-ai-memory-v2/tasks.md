# Tasks: Journal AI 85%+ Automation, Hybrid Memory, Jev & Adaptive Dossier (journal-ai-memory-v2)

## 1. Group 0 — Schema v3, Backup Migration & Contract Freeze (`GPT-6 Astra`)

- [x] 1.1 升级 `internal/db/{schema.sql,db.go,db_test.go}` 与 `internal/settings/{backup.go,restore.go,backup_test.go}` 至 `SchemaVersion = 3`（增补 `trade_review_meta`、`daily_review_meta`、`ai_runs`、`memory_entries` 四张 `STRICT` 表，打通 `v1 → v2 → v3` 与 `v2 → v3` 备份恢复校验）
- [x] 1.2 扩展 `internal/contracts/types_*.go` 并生成 `frontend/src/contracts/{types.ts,api.ts}`（涵盖 `TradeReviewPatch`、`revision`、`lesson_summary_md`、`WorkedItems/DidntItems/ReflectionPrompts`、多用途 `AIConfig`、分章 `DiagnoseDay*`、`Memory*` 及跨页 AI 契约），确保 `./scripts/verify.sh` 通过

## 2. Wave 1 Backend & AI Core — Disjoint Parallel Worktrees (`GPT-6 Astra` + `Gemini 4c`)

- [x] 2.1 **W1 (`GPT-6 Astra`)**：实现 `internal/memory/**`（纯 Go 中文预分词派生 `FTS5` + 可选 `BLOB float32` 向量 `RRF(k=60)` 检索引擎、SQL 近 5/20 日趋势与立规矩再犯对账、原书笔记切块导入与 `/api/v1/memory/*` 路由）及 `internal/exporter/**` 双卡与未审草稿标记导出
- [x] 2.2 **W2 (`GPT-6 Astra`)**：实现 `internal/intraday/**` 与 `internal/journal/**`（`PATCH /intraday/trades/{id}/review` 窄更新与 `409` 乐观锁、`<!-- entry-checklist -->` 守护、确定性关键单标记、当日最深净亏/真亏损加仓/`<60s` 秒反手核算、`daily_review_meta` 与 `ai_runs` 读写）
- [x] 2.3 **W3 (`GPT-6 Astra`)**：实现 `internal/ai/**`（`deepseek-v4-pro` 推理模型兼容与 `8192` 预算/`120s` 超时/`512` 测试预算、AEAD v2 多密钥加密与备份脱密、`zen_mode` 外发脱敏与输出金额核验、TypeSafe Jev `/v1/systemone` 客户端、可选 Embedding 客户端、防 SSRF + 美东时间锁外部参考与白名单搜索）
- [x] 2.4 **W4 (`Gemini 4 Carbon`)**：实现 `internal/aicoach/**` 与 `internal/macrocal/**`（Al Brooks 反马后炮分章提示词体系、证据不足拒编护栏、灵魂反思追问生成、Jev 闭合打标与重排问题集、美股宏观日历库，以及 CSV 表头映射/批量裸单起草/五层归因体检/原书拆卡/股票纪律体检合成器）

## 3. Wave 1 Frontend UX — Disjoint Parallel Worktrees (`Frontend · Opus 5.5`)

- [x] 3.1 **W5 (`Opus 5.5`)**：重构 `frontend/src/features/history/**` 内容自适应超宽屏展开页（数据页 `156rem` 分宽、2 腿收起、多腿跨双栏零横滚、无图零灰框、裸单 `44px` 补全条与批量/单笔 AI 起草）及 `frontend/src/features/journal/**` + `frontend/src/components/trade/**`（`01` 阅读态平衡布局、`02` 关键单金轨/小单折叠/双卡心得总结/单笔 `PATCH` 采纳/双语弹窗切换、`05` 结构化得失与跳笔返回胶囊、并行分章诊断与紫色 `AI 草稿` 非破坏审阅流、`zen_mode` 数字芯片打码）
- [x] 3.2 **W6 (`Opus 5.5`)**：升级 `frontend/src/features/settings/**`（主模型/Jev/Embedding/白名单搜索配置面板、知识库与记忆管理面板、读书笔记一键拆卡弹窗）及 `frontend/src/features/{entry,analytics,stocks}/**`（CSV 智能表头映射、五层归因漏水点体检卡、股票持仓纪律与风控盲区体检卡）

## 4. Wave 2 Integration, Full E2E Regression & Independent HardReview (`GPT-6 Astra`)

- [ ] 4.1 合入全部并行分支并接通 `internal/server/router.go`，在 `frontend/src/features/regression/hardreview-r1.mjs` 新增 `T10` 端到端测试套件（覆盖 DeepSeek 推理响应、`zen_mode` 抓包零金额外泄、`PATCH` `409` 乐观锁与成交腿保护、`v1/v2/v3` 备份恢复与中文检索、超宽屏自适应展开页与复盘 AI 全流程、防 SSRF 拦截），通过 `./scripts/verify.sh` 与 `./scripts/verify-e2e.sh`
- [ ] 4.2 启动全新零历史会话的 `HardReview · GPT-6 Astra` 完成终审复核并清零所有 P0/P1/P2 问题，热重启 `127.0.0.1:8791` 服务交付验收
