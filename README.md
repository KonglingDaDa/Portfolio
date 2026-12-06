# Ratilog — Investment & Trading

美股与期货本地交易复盘及投资组合管理桌面平台。由 **夏目ヒカル** 与 **参宿四** 联合设计与构建。

## 安装包下载

请前往 **[GitHub Releases 最新版本页面](https://github.com/KonglingDaDa/Portfolio/releases/latest)** 下载对应系统的安装包：

| 操作系统与芯片架构 | 安装包文件名 | 启动说明 |
| --- | --- | --- |
| **Windows（主流 x64 电脑）** | `portfolio-windows-amd64.zip` | 解压后运行 `portfolio.exe`（可加 `--desktop` 打开桌面界面） |
| **Windows（ARM64 设备）** | `portfolio-windows-arm64.zip` | 解压后运行 `portfolio.exe` |
| **macOS（Apple M1–M4 芯片）** | `portfolio-darwin-arm64.zip` | 解压得到 `Portfolio.app`，拖入「应用程序」打开 |
| **macOS（Intel 芯片）** | `portfolio-darwin-amd64.zip` | 解压得到 `Portfolio.app`，拖入「应用程序」打开 |
| **Linux（x86_64 / ARM64）** | `portfolio-linux-amd64.zip` / `portfolio-linux-arm64.zip` | 解压后运行 `./portfolio` |

## 在线自动更新与安全校验

- **一键平滑自更新**：已安装用户无需重复手动下载压缩包。打开软件左下角 **「设置与数据中心 → 软件更新」**，点击「立即检查更新」即可自动完成校验、账本微备份与平滑重启升级。
- **离线单真源与签名校验**：所有交易账本、图表截图与配置均保存在本机本地目录，不上传云端。每次发布的 `latest.json` 均附带 **Ed25519 数字签名（`latest.json.sig`）** 与各平台安装包 **SHA-256** 校验值，客户端升级前自动验签并执行替身自检。

## 版权声明

© **夏目ヒカル · 参宿四** · All Rights Reserved.  
本仓库仅用于分发 **Ratilog** 官方编译签名安装包与自更新清单，不公开项目源代码。未经授权禁止反编译、二次分发或商业挪用。
