# Spec: Settings Update Center UI & One-Click Release Pipeline

## ADDED Requirements

### Requirement: Settings Update Center & Calm Sidebar Badge
前端 SHALL 在「设置与数据中心」提供独立的「软件更新」标签页，并在检测到待安装新版时于左侧边栏底部展示非侵入式提示徽标（严禁使用右侧抽拉展开页）。

#### Scenario: Configuring check interval and viewing verified release notes
- **WHEN** 用户进入「设置与数据中心 → 软件更新」切换巡检周期（1 小时 / 3 小时 / 6 小时 / 仅手动）或查看已就绪的新版本
- **THEN** 配置实时持久化至 `app_settings` 并即时重排后端定时器；发行说明以安全纯文本段落展示版本号、包大小、SHA-256 摘要及「Ed25519 签名已核验 · 替身自检通过」标识

#### Scenario: Smooth one-click restart and instance handover reload
- **WHEN** 更新状态为 `READY_TO_RESTART` 且用户点击「立即重启并完成更新」
- **THEN** 前端收到 `202 Accepted` 后展示重连进度提示，轮询 `/api/v1/health` 直到检测到新 `instance_id` 在线后自动刷新加载新版（若发生看门狗回滚则展示回滚告警横幅）

### Requirement: Release Signing CLI & GitHub Actions Dual-Platform Workflow
仓库 SHALL 提供 `cmd/portfolio-release` 签名打包工具与 `.github/workflows/release.yml`，支持推送版本标签一键产出 Windows 与 macOS 签名发布包。

#### Scenario: Packaging and self-verifying release manifest
- **WHEN** 执行 `cmd/portfolio-release` 对构建好的发布产物打包签名
- **THEN** 生成包含可执行权限元数据的平台 ZIP 包、精确的 `latest.json` 与 `latest.json.sig`，并在命令退出前用内置公钥完成一次本地回环验签
