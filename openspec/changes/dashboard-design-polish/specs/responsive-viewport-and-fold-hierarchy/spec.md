# Spec Delta

## Purpose

保障标准笔记本（`1440×900`）首屏完整呈现核心监控视图、消除并排卡片高度失衡留白空洞、为超宽屏（`3440px`）提供表单收窄与看板延展的按页分宽布局，并确保手机窄屏（`375px`）零横向溢出与顺畅触控体验。

## ADDED Requirements

### Requirement: Above-the-Fold Monitoring Fit at 1440x900 and Hole-Free Card Rows
在 `1440×900` 标准桌面视口下，日内「统计总览」的 KPI 带、完整收益回撤主图与月度交易日历 SHALL 在首屏高度内完整可见，股票「统计总览」的 6 格 KPI 带 SHALL 保持单行排列以使主监控图与核心卡片不被挤出首屏；并排卡片行 MUST 保持内容高度均衡：收益分析瀑布图下方的重复明细表默认折叠（常驻展示对账尾差状态），深度分析 `MAE / MFE` 散点图右侧未点选单笔时默认展示异常交易快览列表。

#### Scenario: 在 1440x900 视口打开日内统计总览与股票总览
- **WHEN** 浏览器视口尺寸为 `1440×900` 且用户分别访问 `#overview` 与 `#stocks-overview`
- **THEN** `#overview` 的 KPI、收益回撤曲线及当月日历底部均位于首屏可见区内，`#stocks-overview` 的 6 个 KPI 呈单行排布

#### Scenario: 查看深度分析 MAE/MFE 卡与股票收益分析收益桥行
- **WHEN** 用户在未点选散点的初始状态下查看 `MAE / MFE` 卡，并查看股票收益分析的「收益桥 + 个股总贡献」卡片行
- **THEN** `MAE / MFE` 右栏展示可点击定位的重点异常单列表，收益桥默认折叠重复数字明细并保留对账尾差行，左右卡片底部无半截空白大洞

### Requirement: Per-Route Width Strategy on Ultrawide Displays
系统主内容容器 SHALL 区分「表单/配置页」与「数据看板/宽表页」的宽度策略：在超宽屏（如 `3440×1440`）下，交易录入（`#entry`）与设置中心（`#settings`）MUST 限制在舒适阅读宽度（约 `1248px`）以内以避免单行控件过度拉扯，而数据看板与主列表页 SHALL 支持宽屏延展并与顶栏内边距对齐。

#### Scenario: 在 3440x1440 超宽屏切换设置中心与数据看板页
- **WHEN** 用户在 `3440×1440` 视口下分别打开 `#settings` 与 `#overview` / `#stocks-overview`
- **THEN** `#settings` 表单卡片收拢在紧凑阅读宽度内，看板页则充分利用宽屏空间且不破坏卡片比例

### Requirement: Zero Horizontal Overflow, Modal Navigation, and Touch Scroll Pass-Through at 375px
在 `375×812` 窄屏视口下，全站全部 10 个路由的文档横向滚动宽度 MUST 等于视口宽度（`scrollWidth === innerWidth`，宽数据表仅在其表格容器内部横向滚动）；复盘日志「交易教训」输入行在窄屏下 MUST 自动折行以保证标题输入框完整可写；窄屏点击菜单按钮 SHALL 以带遮罩的模态抽屉浮层打开导航（支持点击遮罩、路由跳转或 `Escape` 关闭），绝不将顶栏顶出视口；所有图表容器 MUST 允许单指纵向滑动穿透滚动页面。

#### Scenario: 在 375x812 视口遍历股票四页、复盘教训输入与移动端导航菜单
- **WHEN** 在 `375×812` 视口打开股票任一页面、展开移动端导航菜单并编辑单日复盘的交易教训标题
- **THEN** 页面无任何整页横向溢出，导航以浮层展开且顶栏保持在原位，交易教训标题输入框占满行宽正常输入
