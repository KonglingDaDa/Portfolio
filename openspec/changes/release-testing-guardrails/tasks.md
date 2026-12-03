# Tasks: Release Testing Guardrails & 3-OS Native CI

## Group 1: Backend Guardrails (Pkg A — Disjoint Go Paths)

- [x] 1.1 引入 `pgregory.net/rapid`，新增 `internal/intraday/property_invariants_test.go` 与 `internal/stocks/property_fifo_test.go` 验证定点数核算与 FIFO 属性不变量
- [x] 1.2 新增 `internal/analytics/golden_reconciliation_test.go` 验证跨月、多工作表、犯规日、R/$ 双单位与四维归因黄金对账恒等式
- [x] 1.3 生成并冻结 `internal/db/testdata/v0.1.0-ledger.db` 与 `v0.1.0-backup.zip`，新增 `internal/db/frozen_compat_test.go` 验证历史真文件打开、迁移、备份恢复与接口兼容
- [x] 1.4 升级 `internal/updater/integration_test.go` 支持 `linux` / `windows` / `darwin` 三端原生运行 8 项真二进制自更新与故障回退测试（处理 Windows `.exe` 后缀与句柄释放顺序）

## Group 2: Frontend Vitest & Modular Playwright E2E (Pkg B — Disjoint Frontend Paths)

- [x] 2.1 在 `frontend/package.json` 安装锁死 `vitest` 与 `@playwright/test`，配置 `vitest.config.ts` 与 `playwright.config.ts`（`forbidOnly`、`retries`、`trace: 'on-first-retry'`）
- [x] 2.2 新增前端核心单测（`updateStore.test.ts`、`diagnosisStore.test.ts`、格式化与隐私脱敏工具单测）
- [x] 2.3 构建独立 Go 实例测试夹具 `frontend/e2e/helpers/`，将 `hardreview-r1.mjs` 全部 29 项断言无损拆分为模块化 `.spec.ts` 并退役旧裸脚本
- [x] 2.4 新增 4 组缺失全栈 E2E：`self-update.spec.ts`（基于 `-overlay` 真二进制更新交接与回退 UI）、`statistics-polish.spec.ts`（`F` 犯规日联动、月度对账、四维归因切卡）、`backup-restore.spec.ts`（浏览器备份下载与恢复重置校验）、`journal-export.spec.ts`（复盘 Markdown/Notion ZIP 导出校验）

## Group 3: Verification Scripts, Dual Workflows & Cloud Acceptance (Pkg C)

- [x] 3.1 更新 `Makefile`、`scripts/verify.sh`（纳入 `Vitest` 与 `smoke-native.py`）与 `scripts/verify-e2e.sh`（移除 `/tmp` 依赖，改调 `npm --prefix frontend run test:e2e`）
- [x] 3.2 新增 `.gitattributes`、`.github/workflows/ci.yml` 并升级 `.github/workflows/release.yml`（`actions/checkout@v7`、`go test -race`、Playwright Trace 产物归档、Linux/Windows/macOS 三端原生冒烟与进程自更新门禁），同步更新 `AGENTS.md` 与 `README.md`
- [ ] 3.3 完成本机全量门禁、`HardReview · GPT-6 Astra` 独立审查，推送 GitHub `main` 并实测验证云端三端 CI 全绿
