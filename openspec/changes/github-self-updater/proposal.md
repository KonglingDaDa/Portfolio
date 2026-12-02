# Proposal: GitHub Signed Self-Update Engine, 5s Watchdog Auto-Rollback & One-Click Release Pipeline

## Why

1. **桌面分发后缺乏远程修复通道**：Portfolio 作为本地运行的跨平台桌面端应用（Windows `.exe` 与 macOS `Portfolio.app`），一旦打包分发出去，发现线上缺陷只能让用户手动重新下载覆盖，维护成本高且易误伤本地 `state/` 数据目录。
2. **常规自更新极易踩中限流与自砖陷阱**：
   - 直接轮询 `api.github.com/repos/.../releases/latest` 会撞上未认证 IP **60 次/小时**限流墙，导致巡检大面积 `403` 失效；
   - 缺少非对称签名（Ed25519）、SHA-256 完整性校验、上岗前替身自检（`--self-check`）与启动失败自动回滚（Watchdog Rollback）时，一旦遇到残包、架构错配或启动崩溃，客户端会直接“一更即砖”，永久失去自愈能力；
   - Windows 锁死运行中 `.exe`、macOS Apple Silicon 强杀签名破损二进制，以及更新重启撞上正在运行的 AI 诊断或 SQLite WAL 写入，均需操作系统级原子交接与账本预备份保护。

## What Changes

围绕默认仓库 `https://github.com/KonglingDaDa/Portfolio` 落地「零限流静态清单 + 四道防自砖保险栓 + Windows/macOS 双端一键签名发版」完整闭环：

- **版本单真源与健康实例标识（`internal/buildinfo` + `/api/v1/health`）**：
  - 引入编译期可注入 SemVer 版本号（默认 `v0.1.0`，支持 `-ldflags "-X portfolio/internal/buildinfo.Version=vX.Y.Z"`）、内置 32 字节 Ed25519 发版公钥与进程唯一 `instance_id`；
  - `GET /api/v1/health` 同步返回 `version` 与 `instance_id`，供更新看门狗与前端重连探针精确判定新进程接管成功。
- **后端常驻巡检与四重防自砖自更新引擎（`internal/updater` + `cmd/portfolio`）**：
  - **免限流巡检 + 可选私有仓兼容**：公开仓默认拉取 `https://github.com/KonglingDaDa/Portfolio/releases/latest/download/latest.json` 与 `latest.json.sig`（配 `ETag / If-None-Match` 缓存，零消耗 GitHub REST API 配额）；设置页高级折叠区保留仓库地址覆盖（严格 HTTPS `github.com/<owner>/<repo>` 防 SSRF 白名单）与可选只读 Token（`0600` 存 `state/.update-token`，绝不入库或进备份包）以兼容私有仓；
  - **常驻后台调度**：支持 **每 1 小时 / 每 3 小时（默认）/ 每 6 小时 / 仅手动** 定时巡检；默认开启后台静默预下载与验签，默认关闭空闲自动静默重启（由用户点击按钮重启，且可选开启空闲自动更新开关）；
  - **四道防自砖门禁**：① Ed25519 签名验证 `latest.json.sig` → ② 隔离暂存流式下载并核对字节数与 SHA-256 + 数据库 `min_schema_version` 兼容校验 → ③ 执行候选二进制 `--self-check`（校验内嵌前端产物、SQLite 迁移与公钥初始化）→ ④ 替换前用 `VACUUM INTO` 生成 `state/backups/pre-update-*.db` 微备份（保留最近 5 份），再由独立 `--update-worker` 完成 Windows `.exe` / macOS `Portfolio.app` 原子换包与 **8 秒健康看门狗探测**，超时或崩溃立即回退 `.prev` 旧版并记录 `ROLLED_BACK` 原因；
  - **活跃任务护栏**：存在运行中的 AI 诊断作业时，`POST /api/v1/settings/update/apply` 返回 `409 CONFLICT`，严禁中途腰斩任务。
- **设置页「软件更新」面板与侧栏新版徽标（`Frontend · Opus 5.5`）**：
  - 在「设置与数据中心」新增独立 `软件更新` 标签页，展示当前版本/架构、巡检状态、下载进度、发行说明（纯文本安全渲染防 XSS）、Ed25519 验签与替身自检徽标、巡检周期切换（1h / 3h / 6h / 手动）、自动预下载与空闲自动更新开关，以及折叠的高级仓库源配置；
  - 当有新版就绪时，左侧栏底部「设置与数据中心」显示克制的新版胶囊提示（不使用右侧抽拉展开页）；点击「立即重启并完成更新」后，前端自动轮询 `/api/v1/health` 等待新 `instance_id` 上线并平滑刷新。
- **一键签名打包工具与 GitHub Actions 双端发版工作流（`cmd/portfolio-release` + `.github/workflows/release.yml`）**：
  - 提供 `cmd/portfolio-release`（`keygen` 生成密钥对、`package` 打包 Windows `amd64/arm64` `.zip` 与 macOS `arm64/amd64` `Portfolio.app.zip` 并签发自验通过的 `latest.json` + `latest.json.sig`）；
  - 配备 `.github/workflows/release.yml`，推送 `v*.*.*` 标签即自动跑完测试、构建 Windows + macOS 双端四架构包、签名并发布 GitHub Release。

## Non-goals

- 绝不接入任何券商实盘自动下单接口或索取交易密码（严守 `docs/INTENT.md` 红线）。
- 绝不将任何私钥（`PORTFOLIO_RELEASE_PRIVATE_KEY`）或 GitHub Token 提交入仓、写入日志或打包进备份 ZIP。
- 绝不在用户存在运行中 AI 诊断任务时强制杀进程重启，且默认不在未开启“空闲自动更新”时静默打断前端录单操作。
- 绝不绕过 Ed25519 签名或 `--self-check` 提供“忽略校验强制安装坏包”的后门开关。

## Capabilities

- `self-update-security-and-handover`：GitHub 免限流清单巡检、Ed25519 + SHA-256 校验、`--self-check` 替身预检、SQLite 更新前微备份、Windows/macOS 原子替换与看门狗失败自动回滚。
- `settings-update-center-and-release-ci`：设置中心「软件更新」面板、侧边栏新版提醒、平滑重启重连体验，以及 `cmd/portfolio-release` 与 GitHub Actions 自动打包签名工作流。
