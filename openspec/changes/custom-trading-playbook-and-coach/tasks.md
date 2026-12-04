# Tasks: Universal Custom Trading Playbook, DOCX/Vision Ingestion & Inline Day Chat

## 1. Contracts & Clean Specification
- [x] 1.1 重置未脱敏分支提交，删除内嵌私人数据包与定制流派预设，确立通用空白默认的 `TradingPlaybook`、`.docx` 导入、识图拆卡与 `DayChat` Go/TS 契约并完成 `openspec validate`

## 2. Backend Universal Implementation
- [x] 2.1 重构 `internal/settings/`（`playbookconfig` 默认全空、`HasContent` 判空、标准品种代码校验，移除 `preset` 路由）与 `internal/memory/`（保留受界流式 `.docx` 导入，移除内置私人包导入）
- [x] 2.2 重构 `internal/ai/` 与 `internal/server/`（仅在 `enabled && HasContent` 时注入 `TradingPlaybook`，移除定制 5 项家规预检与 `PA_STRATEGY_MODULE` 硬编码路由，保留通用识图拆卡、多轮 `day-chat` 与原子词法级 Zen 脱敏），通过 `go test -race ./...`

## 3. Frontend Universal UI Refactor
- [x] 3.1 重构 `TradingPlaybookPanel`（首次打开默认全空，合并为自由排版的「核心交易逻辑」与「复盘关注点与 AI 点评要求」+ 可选名称/看盘软件/关注品种/自定义标签池，无固定五槽位与定制家规开关）
- [x] 3.2 更新 `MemoryKnowledgePanel`（移除内置书稿包按钮，保留通用 `.docx` 与 Markdown 导入）、`DayFreeChatCard`（通用快捷追问词）及全部 Vitest 单测

## 4. Verification, Independent Review & Rollout
- [x] 4.1 更新 `frontend/e2e/trading-playbook-chat.spec.ts` 全栈 E2E，执行全仓与 Git 全历史零私人策略词扫描，通过 `./scripts/verify.sh`、`./scripts/verify-e2e.sh` 与 `HardReview · GPT-6 Astra` 独立审查
- [x] 4.2 热更新美东 `127.0.0.1:8791` 服务，仅从本机 gitignore 目录 `state/` 将个人数据回填至本地 `ledger.db` 并完成浏览器实测；将 100% 脱敏通用源码同步至 GitHub 公开仓并确认远端物理零私人策略残留
