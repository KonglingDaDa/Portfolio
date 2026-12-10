# Ratilog — Investment & Trading

美股与期货本地交易复盘及投资组合管理桌面平台。由 **夏目ヒカル** 与 **参宿四** 联合设计与构建。

## 安装包下载

请在最新发行页下载对应系统的安装包。[GitHub Releases](https://github.com/KonglingDaDa/Portfolio/releases/latest)

| 操作系统与芯片架构 | 安装包文件名 | 启动说明 |
| --- | --- | --- |
| **Windows（主流 x64 电脑）** | `Ratilog-windows-x64.exe` | 双击打开主窗口。关窗后保留右下角托盘。 |
| **Windows（ARM64 设备）** | `Ratilog-windows-arm64.exe` | 双击打开主窗口。关窗后保留右下角托盘。 |
| **macOS（Apple 芯片）** | `Ratilog-macos-arm64.dmg` | 打开 DMG，把 Ratilog 拖入「应用程序」。启动后在顶部菜单栏打开主面板。 |
| **macOS（Intel 芯片）** | `Ratilog-macos-x64.dmg` | 打开 DMG，把 Ratilog 拖入「应用程序」。启动后在顶部菜单栏打开主面板。 |
| **Linux（x86_64 / ARM64）** | `portfolio-linux-amd64.zip` / `portfolio-linux-arm64.zip` | 解压后运行 `./portfolio` |

Windows 主窗口显示在任务栏。通过右下角托盘菜单可重新打开主窗口或退出 Ratilog。macOS 通过顶部菜单栏提供相同入口。macOS 安装包使用临时签名，首次启动时系统可能显示安全提示。

## 在线自动更新与安全校验

- **一键平滑自更新**：已安装用户无需重复手动下载压缩包。打开软件左下角 **「设置与数据中心 → 软件更新」**，点击「立即检查更新」即可自动完成校验、账本微备份与平滑重启升级。
- **离线单真源与签名校验**：所有交易账本、图表截图与配置均保存在本机本地目录，不上传云端。每次发布的 `latest.json` 均附带 **Ed25519 数字签名（`latest.json.sig`）** 与各平台安装包 **SHA-256** 校验值，客户端升级前自动验签并执行替身自检。

## 版权声明

© **夏目ヒカル · 参宿四** · All Rights Reserved.  
本仓库仅用于分发 **Ratilog** 官方编译签名安装包与自更新清单，不公开项目源代码。未经授权禁止反编译、二次分发或商业挪用。
