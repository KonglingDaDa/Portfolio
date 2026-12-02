# Design: Bulletproof GitHub Self-Updater & One-Click Release Pipeline

## Context & Confirmed Assumptions (AI 自定项与已拍板参数)

1. **默认发版仓库**：`https://github.com/KonglingDaDa/Portfolio`（内置为 `buildinfo.DefaultRepoURL`；设置页高级折叠区允许覆盖为任意合法的 `https://github.com/<owner>/<repo>`，备份恢复时若检测到非合法 GitHub HTTPS 源则拒绝或重置，防止恶意备份投毒）。
2. **公开仓与私有仓无缝双模兼容**：
   - 默认无 Token 时走 GitHub Release 静态下载通道 `https://github.com/<owner>/<repo>/releases/latest/download/latest.json` 与 `latest.json.sig`，带 `ETag` 条件请求，彻底避开 `api.github.com` 未认证 **60 次/小时**限流；
   - 若用户将 `KonglingDaDa/Portfolio` 设为私有仓，只需在设置页高级折叠区填入细粒度只读 Token（以 `0600` 权限单独存于 `<stateDir>/.update-token`，绝不写入 `ledger.db`），后端即自动切换为带 `Bearer` 鉴权的 GitHub Release 资产解析与 `application/octet-stream` 下载（跨域名重定向至 GitHub 对象存储时自动剥离 `Authorization` 头防泄露与 S3 400）。
3. **默认巡检与执行策略**：
   - `check_interval_hours` 默认 `3`（可选 `1` / `3` / `6` / `0(仅手动)`），进程启动 30 秒后执行首次后台静默检查；
   - `auto_download` 默认 `true`（发现高于当前 SemVer 的新版后自动下载至 `<stateDir>/.update-stage/` 并完成 Ed25519 + SHA-256 + `--self-check` 预检，置为 `READY_TO_RESTART`）；
   - `auto_apply_idle` 默认 `false`（默认由用户手动点击「立即重启并完成更新」生效；用户主动开启该开关后，仅在 `READY_TO_RESTART`、无运行中 AI 诊断且最近 10 分钟无写操作请求时自动触发平滑更新）。
4. **官方发版目标平台**：官方 GitHub Actions 与 `cmd/portfolio-release` 产出 **Windows（`windows/amd64`, `windows/arm64`）** 与 **macOS（`darwin/arm64`, `darwin/amd64` `Portfolio.app.zip`）** 双端四包；同时 `internal/updater` 在 `linux` 环境下亦完整支持相同的 ZIP/单文件解压与 `--update-worker` 交接，以便在本地 CI 与美东测试机上运行 100% 真实多进程升级与坏包自动回滚闭环测试。

## Release Manifest & Cryptographic Verification

`latest.json` 采用确定性 JSON 结构，由 `latest.json.sig`（对 `latest.json` 原始字节的 Ed25519 签名，128 字符小写 hex 编码）保护：

```json
{
  "schema": 1,
  "version": "v0.2.0",
  "published_at": "2026-12-03T00:00:00Z",
  "min_schema_version": 1,
  "ledger_schema_version": 3,
  "notes": "1. 修复统计总览...
2. 新增...",
  "assets": {
    "windows/amd64": {
      "name": "portfolio-windows-amd64.zip",
      "url": "https://github.com/KonglingDaDa/Portfolio/releases/download/v0.2.0/portfolio-windows-amd64.zip",
      "size_bytes": 18452010,
      "sha256": "..."
    },
    "darwin/arm64": {
      "name": "portfolio-darwin-arm64.zip",
      "url": "https://github.com/KonglingDaDa/Portfolio/releases/download/v0.2.0/portfolio-darwin-arm64.zip",
      "size_bytes": 17920144,
      "sha256": "..."
    }
  }
}
```

**安全硬门禁**：
1. **Ed25519 验签先行**：未通过内置 `buildinfo.PublicKeyHex` 验签的 `latest.json` 一律丢弃，不解析资产 URL，不发起任何包下载。
2. **严格主机与路径白名单（防 SSRF 与防 Zip-Slip）**：
   - `repo_url` 仅允许 `https://github.com/<owner>/<repo>`（测试环境仅在显式注入测试选项或 `http://127.0.0.1:<port>` 测试桩下放行）；
   - `assets[*].url` 主机必须匹配配置源主机（允许 GitHub 官方 Release CDN 重定向目标 `objects.githubusercontent.com` / `release-assets.githubusercontent.com`，且重定向禁止落向私网/环回地址）；
   - ZIP 解压严格校验条目数量上限、单文件与总解压字节上限（防止 Zip Bomb），拒绝 `..`、绝对路径与符号链接（防止 Zip-Slip）。
3. **TOCTOU 防护与 `--self-check` 替身预检**：
   - 资产下载写入 `<stateDir>/.update-stage/<version>/`（权限 `0700`），边流式限长写入边计算 SHA-256，核对 `size_bytes` 与 `sha256` 完全一致后提取目标可执行文件，并在固定隔离路径执行 `<staged_bin> --self-check`（5 秒超时）；
   - `--self-check` 在不绑定网络端口、不触碰真实账本的前提下验证：① 内嵌前端 `index.html` 可读非空；② 内存/临时目录 `db.Open` + `db.Migrate` 成功；③ `buildinfo` 版本与公钥合法，输出 JSON 并以退出码 `0` 结束。

## Two-Phase Atomic Handover & Watchdog Rollback

```text
[Running Server v0.1.0]
  │ 1. Check !ai.HasActiveJobs() -> else 409 CONFLICT
  │ 2. Re-verify staged binary SHA-256 matches verified manifest (anti-TOCTOU)
  │ 3. VACUUM INTO <stateDir>/backups/pre-update-v0.1.0-to-v0.2.0-<ts>.db (keep latest 5)
  │ 4. Copy proven-healthy running TargetExec -> <stateDir>/.update-stage/worker-<ts>[.exe], write handover.json
  │ 5. Spawn detached: worker --update-worker handover.json
  │ 6. Return HTTP 202 Accepted { applying: true, old_instance_id, target_version }
  ▼ 7. After 150ms flush: cancel server context -> graceful HTTP Shutdown + SQLite WAL close -> exit 0
[Detached Worker Process (runs from .update-stage, NOT locking target executable)]
  │ 8. Wait up to 10s for old_pid exit / target port release
  │ 9. Atomic swap:
  │    - Rename <targetExec> -> <targetExec>.prev (works on Windows, macOS Portfolio.app/Contents/MacOS/portfolio-service, Linux)
  │    - Install verified candidate -> <targetExec> (0755; strip quarantine xattr on darwin if present)
  │ 10. Spawn new primary server (<targetExec> with original --addr & --state-dir, omitting --desktop so browser doesn't open duplicate window)
  │ 11. Poll http://<addr>/api/v1/health for up to 8s:
  │     ├─ PASS (status=="ok" && version==target_version && instance_id!=old_instance_id):
  │     │    write outcome.json { kind: "SUCCEEDED" }, clean stage temp, exit 0
  │     └─ FAIL (process exited early or health timeout):
  │          kill broken child -> restore <targetExec>.prev -> <targetExec>
  │          unconditionally restore pre-update backup db (verified via mode=ro) -> respawn known-good old server (5 retries)
  │          write outcome.json { kind: "ROLLED_BACK", message: reason } -> exit 0
```
