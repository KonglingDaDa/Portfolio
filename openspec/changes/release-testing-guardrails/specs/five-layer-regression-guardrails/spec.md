# Spec: Five-Layer Regression Guardrails

## ADDED Requirements

### Requirement: Deterministic Frontend Unit and Modular Full-Stack E2E Suite
系统 SHALL 在 `frontend/package.json` 中锁定 `vitest` 与 `@playwright/test` 依赖，不得依赖仓库外 `/tmp` 目录下的任何模块；全栈 E2E MUST 保留原 `hardreview-r1.mjs` 的全部 29 项核心回归断言，并覆盖软件自更新、统计总览归因与犯规日联动、整包备份恢复及复盘导出下载。

#### Scenario: Fresh environment runs Vitest and Playwright without /tmp global packages
- **WHEN** 在全新环境执行 `cd frontend && npm ci && npm run test && npx playwright install chromium && npm run test:e2e`（提前构建 `./bin/portfolio`）
- **THEN** Vitest 单测与全部模块化 Playwright E2E 测试套件 MUST 全部通过（退出码 `0`），且 CI 模式下若残留 `test.only` / `describe.only` MUST 立即失败阻断。

#### Scenario: Software Update UI and sidebar badge end-to-end handover and rollback
- **WHEN** 浏览器打开应用且本地签名测试源发布新版本
- **THEN** 侧边栏与 `#settings?tab=update` MUST 依次展示发现新版、下载校验就绪（`新版就绪`）、活跃 AI 任务期间点击重启返回 `409` 温和提示、空闲重启交接后自动识别新 `instance_id`，以及当候选版本启动失败时展示自动回退横幅与原因并支持点击「知道了」消隐。

#### Scenario: Statistics polish, backup restore, and journal export round-trip in browser
- **WHEN** 用户在 `#statistics` 切换季度对账、点击 `F` 犯规日日历格并切换至 `区间盈亏归因` 标签页，随后在 `#journal` 导出 ZIP 并在 `#settings?tab=backup` 下载备份再导入新实例
- **THEN** 图表犯规标记与归因维度（`SYMBOL` / `SETUP` / `TRADE_STYLE` / `SESSION`）MUST 正常渲染且零控制台报错，导出的复盘 ZIP 包含 Markdown 正文，恢复后的新实例账本数据完整且 `auto_apply_idle` 为 `false`。

### Requirement: Financial Property-Based Invariants and Frozen Ledger Compatibility
后端测试套件 SHALL 包含基于随机操作序列的定点数核算属性测试、跨维度黄金账本对账测试，以及基于冻结 `v0.1.0` 真实二进制账本与备份包的前向兼容测试。

#### Scenario: Property-based accounting invariants hold across random trade and stock sequences
- **WHEN** 运行 `go test -race ./internal/intraday ./internal/stocks ./internal/analytics`
- **THEN** 随机生成的分批加减仓、手填净盈亏、仅改备注编辑、美股买卖/拆股/分红流水序列 MUST 严格满足首腿 `1R` 不变、总盈亏等于分项之和、FIFO 持仓守恒及超卖拒绝，零数据竞争。

#### Scenario: Frozen v0.1.0 ledger and backup archive open and restore cleanly
- **WHEN** 运行 `go test ./internal/db ./internal/settings` 加载 `internal/db/testdata/v0.1.0-ledger.db` 与 `v0.1.0-backup.zip`
- **THEN** 新版引擎 MUST 无损打开并校验通过所有核心查询接口，恢复备份后历史交易、持仓与复盘记录逐字段一致。

### Requirement: Automated Daily CI and Three-OS Release Verification Workflows
仓库 SHALL 提供 `.github/workflows/ci.yml`（覆盖 `main` 分支推送、PR 与手动触发）与升级版 `.github/workflows/release.yml`，在 Linux、Windows、macOS 三端标准 Runner 上执行真机验证。

#### Scenario: Push to main triggers full Linux E2E and 3-OS native smoke + updater matrix
- **WHEN** 代码同步至 GitHub `main` 分支
- **THEN** `ci.yml` MUST 使用 `actions/checkout@v7` 检出 SHA-256 仓库，自动跑通契约同步检查、`go test -race ./...`、Vitest、Playwright E2E（失败自动上传 `trace.zip` 产物），并在 `ubuntu-latest`、`windows-latest`、`macos-latest` 三端真机跑通原生 `--self-check`、HTTP 读写冒烟及 `TestRealBinaryUpgradeAndRollback` 真实进程交接回退测试。
