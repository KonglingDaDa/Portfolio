# Spec Delta

## Purpose

保障应用在 Windows 与 macOS 双平台具备极低资源占用的原生级运行体验，并提供高专注度专业金融双主题界面、侧边栏布局定制与隐私保护交互。

## ADDED Requirements

### Requirement: Cross-Platform Low-Footprint Execution for Windows and macOS
系统后端与前端构建产物 MUST 通过 Go `embed` 打包为无运行时外部脚本依赖的单体程序（并附带跨平台构建目标与桌面窗口启动/Wails 配置，同时支持 Windows `.exe` 与 macOS `.app`/二进制），网络监听在本地服务模式下 MUST 严格绑定 `127.0.0.1`，且默认不启动任何后台高频轮询协程以确保空闲低内存与零 CPU 消耗。

#### Scenario: 本地单文件启动校验绑定地址与健康状态
- **WHEN** 在本地启动编译后的 `portfolio` 程序并请求健康检查与前端首页
- **THEN** 服务仅监听 `127.0.0.1` 指定端口，首页静态资源与 SQLite 数据库自动完成初始化并在百毫秒内响应就绪

### Requirement: Focused Financial Dual-Theme UI and Navigation Hierarchy
界面左侧边栏顶部 MUST 显示主标题 `Portfolio` 与副标题 `Investment & Trading`，将「日内交易」五页置于第一分组、「股票投资」四页置于第二分组（支持在设置中一键隐藏股票投资分组），底部固定「设置与数据中心」；顶栏 MUST 提供全局持久化的 `R / $` 切换、深色（黑曜石专业金融风，默认）/ 亮色（清爽暖白纸感风）双主题切换、侧栏收起「专注复盘模式」以及一键隐藏绝对金额的「隐私模式（Zen Mode）」开关，所有金融金额与指标数字 MUST 启用等宽数字排版（`tabular-nums`）。

#### Scenario: 开启隐私模式与切换深浅色主题
- **WHEN** 用户点击顶栏「隐私小眼睛」按钮并切换主题开关
- **THEN** 页面所有具体美元盈亏与资产净值脱敏打码（保留百分比与 `R` 倍数走势形态），且深浅色主题平滑切换并在刷新后保持记忆
