# Tasks: GitHub Signed Self-Updater & Release Pipeline

## Group 0: Skeleton & Shared Contracts (Owner: Commander)
- [x] G0.1 创建 `internal/buildinfo`（默认版本 `v0.1.0`、默认仓库 `https://github.com/KonglingDaDa/Portfolio`、内置 Ed25519 公钥、进程 `InstanceID` 与严格 SemVer 比较器）及单测
- [x] G0.2 扩展 `internal/contracts/types_common.go`（`Health` 增加 `version`、`instance_id`）与 `internal/contracts/types_settings.go`（更新状态、配置、结果 DTO），运行 `go generate ./internal/contracts` 同步 `frontend/src/contracts/types.ts` 并补齐 `frontend/src/contracts/api.ts` 客户端方法

## Group 1: Backend Self-Updater, Watchdog Rollback & Release Tooling (Owner: GPT-6 Astra, disjoint backend paths)
- [x] G1.1 实现 `internal/updater`：GitHub 免限流 `latest.json` + `latest.json.sig` 巡检（含 `ETag` 与可选 `0600` `.update-token` 私有仓支持）、防 SSRF 校验、流式限长下载、SHA-256 核验、安全 ZIP 解压（兼容 Windows `.exe` 与 macOS `Portfolio.app`）、`app_settings` 持久化及 `restore.go` 备份安全校验
- [x] G1.2 实现 `cmd/portfolio` 的 `--version`、`--self-check` 与 `--update-worker` 双阶段原子替换 + SQLite 更新前微备份 + 8 秒 `/api/v1/health` 看门狗失败自动回滚；接入 `internal/ai` 活跃诊断任务护栏（`409 CONFLICT`）与空闲自动更新调度
- [x] G1.3 实现 `cmd/portfolio-release`（`keygen` / `package` 打包签名自验工具）、更新 `Makefile` / `build-desktop.sh` 支持 `VERSION` 注入，并编写 `.github/workflows/release.yml`（Windows `amd64/arm64` + macOS `arm64/amd64` 自动打包签名发布）
- [x] G1.4 编写完整后端单测与真实多二进制回环集成测试：覆盖篡改签名拦截、坏包 `--self-check` 拦截、毒化候选看门狗自保、截断/损坏账本回滚、端口瞬时占用恢复、启动崩溃看门狗回滚与正常 `v0.1.0 -> v0.2.0` 升级接管

## Group 2: Settings Update Center UI & Sidebar Badge (Owner: Frontend · Opus 5.5 xhigh, disjoint frontend paths)
- [x] G2.1 新增 `frontend/src/features/settings/UpdatePanel.tsx` 并接入 `SettingsPage`「软件更新」标签页与 `EngineStatus.tsx` 版本号显示：支持 1h/3h/6h/手动周期切换、立即检查、下载进度、安全纯文本发行说明、自动预下载/空闲自动更新开关、平滑重启重连探针、回滚横幅及高级仓库源/只读 Token 折叠区
- [x] G2.2 在 `AppLayout.tsx` 与 `AppShellContext.tsx` 接入轻量更新状态感知，当存在待安装新版时于侧栏底部「设置与数据中心」展示克制的新版胶囊提示（严禁使用右侧抽拉展开页）

## Group 3: Independent Security Review, Full Gate & Live Deployment (Owner: HardReview + Commander)
- [x] G3.1 合入前后端分支，派 fresh `HardReview · GPT-6 Astra` 按 `goldfish-review` 四视角执行两轮零历史安全与防自砖独立审查，闭环全部 P0/P1/P2（R2 PASS）
- [x] G3.2 跑通 `./scripts/verify.sh`、`./scripts/verify-e2e.sh` 与更新器新增集成测试，部署替换线上 `127.0.0.1:8791` 并核验进程二进制哈希、`/api/v1/health` 版本号与前端资源哈希
