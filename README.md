# Portfolio — Investment & Trading

支持 **Windows 与 macOS 本地轻量运行**的美股与期货交易复盘及投资组合管理平台（Go 1.24 + 纯 Go SQLite WAL + `shopspring/decimal` 定点数核算 + React 19 / TypeScript）。

## 快速启动

```bash
# 构建前后端内嵌单体程序
make build

# 启动本地服务（严格仅监听 127.0.0.1）
./bin/portfolio --addr 127.0.0.1:8791

# 全量静态检查、契约对齐、单测与跨平台打包验证
./scripts/verify.sh
```

## 签名自更新与一键发版

- 默认更新源：`https://github.com/KonglingDaDa/Portfolio`（支持每 1 / 3 / 6 小时巡检 `latest.json` 与 Ed25519 签名 `latest.json.sig`，替换前强制执行 `--self-check` 替身预检、`VACUUM INTO` 账本微备份，启动异常 8 秒看门狗自动无损回退）。
- 发布新版本：

```bash
# 同步代码至 GitHub（自动桥接 SHA-1 本地工作区与远端 SHA-256 仓库）并推送版本标签触发自动打包签名发版
./scripts/publish-github.sh v0.2.0
```
