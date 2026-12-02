# Spec: Self-Update Security, Verification & Watchdog Handover

## ADDED Requirements

### Requirement: Signed Release Manifest & Zero-Rate-Limit Polling
系统 SHALL 默认从 `https://github.com/KonglingDaDa/Portfolio` 按用户配置间隔（1h / 3h / 6h / 手动，默认 3h）巡检 `latest.json` 与 `latest.json.sig`，并使用内置 Ed25519 公钥完成签名校验。

#### Scenario: Public repository manifest check without hitting GitHub REST API rate limit
- **WHEN** 未配置私有仓 Token 且到达巡检时间或用户点击「立即检查更新」
- **THEN** 后端请求 `<repo_url>/releases/latest/download/latest.json` 与 `latest.json.sig`（携带上次 `ETag`），验签通过且远端 SemVer 高于当前版本时返回 `AVAILABLE`（若开启自动预下载则进入下载预检流）

#### Scenario: Tampered manifest or invalid signature is rejected immediately
- **WHEN** 远端返回的 `latest.json` 内容被篡改或 `latest.json.sig` 与内置 Ed25519 公钥不匹配
- **THEN** 更新器立即拒绝该清单、不发起任何安装包下载、保留原运行状态，并在 `last_error` 中记录签名校验失败

#### Scenario: SSRF and untrusted repository URL rejection
- **WHEN** 用户调用 `PATCH /api/v1/settings/update` 传入非 `https://github.com/<owner>/<repo>` 格式的地址（如内网 IP、HTTP 明文或第三方任意域名）
- **THEN** 接口返回 `400 INVALID_REQUEST`，配置不被修改

### Requirement: Candidate Binary SHA-256 & Pre-Flight Self-Check
系统在标记更新包为 `READY_TO_RESTART` 之前，MUST 完成 SHA-256 校验与子进程 `--self-check` 替身预检。

#### Scenario: Corrupted or crashing candidate binary is blocked before restart
- **WHEN** 下载的更新包哈希不匹配，或解压后的新二进制执行 `--self-check` 返回非零退出码/超时
- **THEN** 更新器删除损坏暂存文件、将状态置为 `ERROR` 并明确报告原因，禁止进入 `READY_TO_RESTART`，更不得关闭当前进程

### Requirement: Pre-Update Ledger Backup, Active AI Guard & Watchdog Auto-Rollback
执行更新替换时，系统 MUST 拦截运行中 AI 任务、自动备份 SQLite 账本，并在新进程健康检查失败时由看门狗自动无损回退至旧版。

#### Scenario: Active AI diagnosis blocks immediate restart
- **WHEN** 后台存在运行中的 AI 诊断任务且调用 `POST /api/v1/settings/update/apply`
- **THEN** 接口返回 `409 CONFLICT` 并提示等待诊断完成或取消后再更新，现役服务不中断

#### Scenario: New version fails to pass health check within watchdog window
- **WHEN** 新版二进制通过静态校验被替换拉起，但在启动后立即崩溃或 8 秒内未在原监听地址通过 `/api/v1/health` 版本核验
- **THEN** `--update-worker` 终止异常新进程，将 `.prev` 旧二进制原子还原并重新拉起旧版服务，写入 `ROLLED_BACK` 结果，且本地交易账本记录零丢失
