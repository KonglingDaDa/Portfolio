# Design: Five-Layer Regression Guardrails

## Architecture & Owned Path Partition

为支持并行无冲突落地，变更严格划分为三个互不相交的工作包：

| Package | Owned Paths | Responsibility |
| :--- | :--- | :--- |
| **Pkg A (Backend Guardrails)** | `go.mod`, `go.sum`, `internal/db/frozen_compat_test.go`, `internal/db/testdata/**`, `internal/intraday/property_invariants_test.go`, `internal/stocks/property_fifo_test.go`, `internal/analytics/golden_reconciliation_test.go`, `internal/updater/integration_test.go` | 冻结 `v0.1.0` 账本与备份兼容测试、`pgregory.net/rapid` 金融核算属性测试、黄金账本对账测试、`TestRealBinaryUpgradeAndRollback` 跨平台（Linux/Windows/macOS）原生支持 |
| **Pkg B (Frontend Vitest & Playwright E2E)** | `frontend/package.json`, `frontend/package-lock.json`, `frontend/tsconfig.json`, `frontend/vitest.config.ts`, `frontend/playwright.config.ts`, `frontend/src/**/*.test.ts`, `frontend/e2e/**`, `frontend/src/features/regression/**` | Vitest 单元测试、`@playwright/test` 工程化配置、既有 29 项断言无损模块化迁移 + 4 组漏测模块补全（软件更新、统计归因与犯规日联动、备份恢复、复盘导出），退役旧单文件裸脚本 |
| **Pkg C (Scripts, CI & Docs)** | `Makefile`, `scripts/verify.sh`, `scripts/verify-e2e.sh`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `AGENTS.md`, `README.md` | 本地一键门禁串联、GitHub Actions 日常 `ci.yml`（含三端真机矩阵与失败 Trace 归档）与 `release.yml` 发版前真机门禁 |

## Key Technical Decisions

1. **Production Binary Security Invariant in `self-update.spec.ts`**：
   - `internal/updater` 生产环境严禁开放自定义 HTTP URL 后门。Playwright 的 `frontend/e2e/self-update.spec.ts` 采用与 `internal/updater/integration_test.go` 完全一致的 `go build -overlay` 机制，在临时目录编译仅用于该测试套件的候选/宿主二进制并注入 `updater.WithTestSource("http://127.0.0.1:<port>", pubKey)`，从而在真浏览器中完整驱动「发现新版 → 侧边栏徽章 → 下载与验签自检 → 活跃任务 409 拦截 → 平滑重启交接 / 启动崩溃自动回退横幅 → 知道了消隐」全链路。
2. **Cross-Platform `TestRealBinaryUpgradeAndRollback` (Windows / macOS / Linux)**：
   - 移除 `runtime.GOOS != "linux"` 跳过限制；按 `exeSuffix()` 处理 `.exe` 后缀与 ZIP 内可执行文件名；
   - 针对 Windows 文件句柄锁特性：在断言查询结束后立即显式 `check.Close()`，并在 `t.Cleanup` / `defer` 中先终止子进程、等待 `!processAlive(pid)` 且 `portFree(addr)`、关闭 `logFile`，确保 `t.TempDir()` 在 Windows 上清理零报错。
3. **Anti-Flake Isolation in Playwright**：
   - `frontend/e2e/helpers/harness.ts` 为每个 spec 提供独立的 `spawnPortfolio()` 夹具（绑定 `127.0.0.1:0` 随机空闲端口 + 独立 `mkdtemp` `--state-dir`），彻底杜绝跨文件 SQLite 状态污染；
   - 全局挂载 `pageerror` 与未预期 `>=500` 响应收集器，测试结束自动断言无静默前端异常；
   - 严禁使用 `page.waitForTimeout` 硬等待；CI 环境配置 `forbidOnly: true`、`retries: 1`、`trace: 'on-first-retry'`、`reducedMotion: 'reduce'`。
4. **GitHub SHA-256 Checkout Compatibility**：
   - 远端仓库 `KonglingDaDa/Portfolio` 为 Git SHA-256 对象格式，所有 GitHub Actions Job（含 Linux、Windows、macOS 矩阵）MUST 统一使用 `actions/checkout@v7`。
