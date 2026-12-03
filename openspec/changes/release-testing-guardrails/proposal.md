# Proposal: Release Testing Guardrails & 3-OS Native CI

## Why

仓库现有 Go 后端单测已达 44 个文件（10,707 行），但工程测试护栏与云端持续集成仍存在 5 处断层：
1. `frontend/package.json` 未声明 Playwright 或 Vitest 依赖，`scripts/verify-e2e.sh` 依赖主机 `/tmp` 临时目录，克隆到新机器或云端 CI 即失效；
2. 1,619 行的 `frontend/src/features/regression/hardreview-r1.mjs` 为单文件裸 `node:assert` 脚本，无模块隔离、无失败 Trace 快照，且漏测了新上线的「软件更新面板与重启交接」「统计总览区间归因与犯规日联动」「整包备份恢复 UI」「复盘导出下载 UI」；
3. 缺少历史正式版（`v0.1.0`）冻结二进制 `ledger.db` 与备份 `.zip` 前向兼容测试，以及随机操作序列的属性不变量测试（Property-based Testing）与跨维度黄金账本对账（Golden Master）；
4. `.github/workflows/` 缺少日常 `ci.yml`（`main` 推送与 PR 零云端拦截），且 `release.yml` 未跑 `go test -race`、契约一致性检查、浏览器 E2E 与 Windows/macOS 原生进程替换验证。

趁公开仓 `KonglingDaDa/Portfolio` 享有 GitHub Actions 标准 Linux / Windows / macOS Runner 免费额度，本变更一次性落地「五道防退化护栏」，确保每次提交与每个新版本发布前自动验透新老功能与跨平台自更新链路。

## What Changes

1. **Layer 1 — Contract & Static Zero-Drift Gate**：在本地 `verify.sh` 与云端 `ci.yml` / `release.yml` 统一执行 `gofmt`、`gen-types -check`（Go DTO ↔ TS `types.ts` 一致性）、`go vet`、`tsc --noEmit` 及禁止 `.only`（Vitest `--allowOnly=false`、Playwright `forbidOnly: !!process.env.CI`）。
2. **Layer 2 — Financial Accounting Property Invariants & Golden Master**：引入纯标准库零传递依赖的 `pgregory.net/rapid`，为日内交易（Flat-to-Flat 首腿 `1R` 锁死、手填 `net_pnl` 优先级、备注编辑幂等、手续费单真源）与美股流水（FIFO 批次守恒、拆股、DRIP、超卖拦截、亚秒/夏令时编辑不乱序）建立随机序列不变量测试；建立跨月、多工作表、犯规日、双单位（`R` / `$`）与四维归因的黄金账本对账测试。
3. **Layer 3 — Frozen `v0.1.0` Binary Ledger & Backup Compatibility**：在 `internal/db/testdata/` 提交由 `v0.1.0` 结构生成的冻结二进制 `v0.1.0-ledger.db` 与 `v0.1.0-backup.zip`（不含任何密钥或真实个人隐私），每次测试自动验证新版打开、只读探针、全套查询接口 `200` 以及备份导入后 `auto_apply_idle=false` 重置与精确数值还原。
4. **Layer 4 — Vitest Frontend Unit Suite + Modular `@playwright/test` Full-Stack E2E**：
   - 在 `frontend` 安装 `vitest` 与 `@playwright/test`；新增前端核心纯逻辑与状态机单测（`updateStore`、`diagnosisStore`、金额脱敏与格式化工具）；
   - 将 `hardreview-r1.mjs` 的全部 29 条既有断言无损拆分为独立模块化 `.spec.ts`，并新增 `self-update.spec.ts`、`statistics-polish.spec.ts`、`backup-restore.spec.ts`、`journal-export.spec.ts` 4 组全栈 E2E，每个测试文件独占临时 `--state-dir` 与真实 Go 服务进程，开启 `trace: 'on-first-retry'` 并彻底移除 `/tmp` 外部依赖。
5. **Layer 5 — Dual GitHub Actions Workflows (`ci.yml` + 3-OS Native `release.yml`)**：
   - 适配 `internal/updater/integration_test.go` 使其在 `linux`、`windows`、`darwin` 三端均可原生运行真实多二进制自更新与故障回退测试；
   - 新增 `.github/workflows/ci.yml`：每次推送 `main`、PR 或手动触发时并行跑 `backend-and-contracts`（含 `go test -race ./...`）、`frontend-and-e2e`（Vitest + Playwright E2E + 失败自动归档 `playwright-report` / `trace.zip`）与 `native-platform-smoke`（`ubuntu-latest` / `windows-latest` / `macos-latest` 三端真机编译、`--self-check`、真实 HTTP 录单探活及三端原生自更新回退集成测试）；
   - 升级 `.github/workflows/release.yml`：发版打包前执行全套契约/竞态/E2E 门禁，并在正式创建/上传 GitHub Release 前通过三端真机矩阵检验打包产物与历史 `v0.1.0` 账本前向兼容，全绿后才发布资产。

## Non-goals

- 不引入实盘券商连接、不在生产 CLI 暴露任何绕过 `https://github.com/<owner>/<repo>` 的测试参数后门（Playwright 自更新测试复用 Go `-overlay` 编译临时测试二进制注入 `updater.WithTestSource`）；
- 不使用脆弱的全页像素级截图死比对（VRT）阻断常规构建，视觉与布局回归使用确定性几何边界断言（如 `scrollWidth <= innerWidth`、首屏高度 `<= 900px`、控件零重叠）；
- 不依赖任何云端付费第三方测试平台（如 Cypress Cloud / BrowserStack）。
