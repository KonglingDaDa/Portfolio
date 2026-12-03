# Portfolio — Investment & Trading

支持 **Windows 与 macOS 本地轻量运行**的美股与期货交易复盘及投资组合管理平台（Go 1.24 + 纯 Go SQLite WAL + `shopspring/decimal` 定点数核算 + React 19 / TypeScript）。

## 快速启动与验证门禁

```bash
# 构建前后端内嵌单体程序
make build

# 启动本地服务（严格仅监听 127.0.0.1）
./bin/portfolio --addr 127.0.0.1:8791

# 全量静态检查、契约对齐、Vitest 单测、Go 测试、三端交叉编译与原生冒烟
./scripts/verify.sh

# 模块化 Playwright 全栈浏览器回归（8 个独立 spec，含自更新交接、统计归因、备份恢复、导出）
./scripts/verify-e2e.sh
```

## 五道防退化护栏与签名自更新

- **五道自动门禁**：Go/TS 契约零漂移校验 → `pgregory.net/rapid` 定点数/FIFO 属性不变量与黄金账本对账 → 冻结 `v0.1.0` 真实账本/备份兼容校验 → `Vitest` + 模块化 `@playwright/test` 全栈 E2E（失败自动归档 `trace.zip`） → GitHub Actions **Linux / Windows / macOS 三端真机矩阵**（含真二进制自更新与 8 种故障回退测试）。
- **默认更新源**：`https://github.com/KonglingDaDa/Portfolio`（静态通道免 Token 零限流，支持每 1 / 3 / 6 小时巡检 `latest.json` 与 Ed25519 签名 `latest.json.sig`，替换前强制执行 `--self-check` 替身预检、`VACUUM INTO` 账本微备份，启动异常 8 秒看门狗自动无损回退）。
- **发布新版本**：

```bash
# 同步代码至 GitHub（自动桥接 SHA-1 本地工作区与远端 SHA-256 仓库）并推送版本标签触发三端真机门禁与自动签名发版
./scripts/publish-github.sh v0.2.0
```
