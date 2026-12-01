# Proposal

## Why

对照 `dashboard-design` 规范对全站 10 个路由及实时接口做多视口（`3440px / 1440px / 375px`）全量审查后，发现当前平台在保留既有 Mineral Dusk-Iris 品牌画风与全部深度复盘字段的前提下，仍存在跨页/同卡金融数据口径不一致（实盘与模拟工作表混算、R 模式期望值分母错位、股票今日盈亏与累计已实现跨页差额、税前毛股息与 DRIP 口径分裂、未开盘月份假 `0.0%`、切换区间骨架闪烁）、`1440×900` 笔记本首屏监控主图与风险信号被截断、35 处说明书式常驻长句挤占版面，以及 `375px` 窄屏横向撑爆与导航错位等问题。本次变更在不改变既有主题风格、不删减任何业务字段（38 项交易档案、6 章节复盘笔记、FIFO 税批预演等）的前提下，一次性根治数据诚实度、视觉焦点层级、零废话浮层收纳与多端视口适配。

## What Changes

- **跨页与同卡金融数据诚实度对齐（Honesty）**：
  - 日内交易历史接口新增 `stats_only` 实盘统计口径过滤与全量匹配 `history_summary` 汇总，确保顶栏「全部实盘合并」在 `#overview`、`#analytics` 与 `#history` 笔数及盈亏严丝合缝，并在分页超 200 笔时保持汇总精确；`#journal` 顶栏不再显示误导性的合并伪选项。
  - 修正 `#analytics` L1「期望值引擎」与 L4「交叉矩阵」在 `R` 单位下误用总笔数作分母的问题，统一使用 `valid_r_count`。
  - 股票板块补齐按标的预扣税 `tax_withheld` 统计字段；统一「持仓今日变动」与「账户净值日变动」标注，合并在仓与已清仓标的的累计已实现盈亏，补齐「被动收入」按标的拆分的 `DRIP` 数据并消除税前/税后混算导致的伪负数柱，统一超额收益与年化收益率主显示口径，修复多账户合并时「风险与信号」漏报未设计划持仓的问题。
  - 消除未开盘/无数据月份的假 `0.0% MTD` 与 `$0.00` 占位，统一渲染 `—` 并静默留白未来日期；对 `<5` 笔小样本指标做弱化降权；为股票四页加载器补齐保留旧画面的半透明 Stale 过渡；为侧栏 `QuantPulse` 接入美股节假日休市日历并取消隐私模式对 `R` 值的误遮罩；修复股票流水汇总带「买入/卖出」共用筛选键同时高亮的交互缺陷。
- **视觉焦点提纯、无障碍双编码与零废话浮层收纳（Salience & Wordless UX）**：
  - 建立全站统一的深色无障碍浮层组件 `InfoTip`（支持悬停、键盘 `:focus-visible` 与 `Escape` 关闭）及轻量同色系弹出日历组件 `DatePopover`（单日、月份、起止区间色带），替换筛选栏与顶栏的原生日期框并清除遮挡股票主图画布的原生 `title` 提示。
  - 将看板页 35 处说明书式解释长句无损收纳至标题/指标旁的 `InfoTip` 气泡，更正设置页过期主题文案。
  - 压低交易日历与持仓热力图中日常健康小波动的色彩饱和度，突出 `F` 级违纪日（含违纪盈利日）、单日异动 `>5%` 持仓与现金跌破下限预警（附一键「记入金」入口）；补齐复盘逐笔盈亏正负上下柱、红线触线符号、行情来源标记、散点图与迷你走势末点等色觉无障碍双编码；将盈利因子圆弧升级为带 `1.0` 保本刻线的水平子弹条；全站常规图标统一收敛至 `16px` 与 `1.5px` 描边。
- **多端视口层级、首屏一屏见底与卡片空洞消除（Viewport & Hierarchy）**：
  - 收紧 `#overview` 筛选栏与主图默认高度，调整 `#stocks-overview` 容器查询断点（`72rem → 64rem`），确保 `1440×900` 标准桌面首屏完整呈现核心 KPI 与主监控视图。
  - 折叠 `#stocks-performance` 瀑布图下重复抄写的 7 行账目表（常驻保留对账尾差行），并在 `#analytics` `MaeMfeCard` 右栏未选中时默认展示异常单 Top 5 快览，彻底填平并排卡片空白大洞。
  - 建立按页容器宽度模式：表单与配置页（`#entry`、`#settings`）收拢至舒适阅读宽（`~1248px`），数据看板与表格页支持宽屏延展并与顶栏对齐。
  - 修复 `375px` 窄屏下股票四页横向溢出、复盘日志「交易教训」输入框挤压成 `47px`、侧栏菜单展开顶飞顶栏（改为模态抽屉浮层）及图表拦截竖滑手势（`touch-action: pan-y`）问题。
- **明确本版不做（Non-goals）**：
  - **绝不改变本仓既有主题画风**：完整保留 Mineral Dusk-Iris（`#E6E3F1` 画布 + `#0D0E18` 曜石黑 Hero + `Paper Mono`）与深色主题、美股多绿空红语义色及单色 `AsciiStandby` 点阵，不套用外部白底蓝字默认模板。
  - **绝不删减任何既有业务字段与深度复盘功能**：`#history` 38 项完整交易档案、`#journal` 6 章节复盘与贴图笔记、`#stocks-holdings` 四宫格（FIFO 税批、卖出预演、Thesis 笔记）及录入表单精确到秒的 `datetime-local` 控件全部原样保留。
  - 物理不接实盘自动下单与券商交易密码，不引入后台高频轮询协程。

## Capabilities

### New Capabilities
- `dashboard-data-honesty`: 保障日内与股票全站跨页、跨卡片及跨单位切换下的定点数统计口径一致、小样本与缺失值诚实表达、美股休市时钟准确及切换筛选时的平滑半透明过渡。
- `dashboard-salience-and-wordless-ux`: 在保持本仓既有主题画风与业务字段完整的前提下，提供异常优先的色彩层级、非颜色无障碍双编码、统一深色浮层提示（收纳常驻解释长句）及同色系轻量日期弹层。
- `responsive-viewport-and-fold-hierarchy`: 保障 `1440×900` 首屏核心监控视图完整可见、同行 Bento 卡片无半截留白空洞、超宽屏表单与看板按页分宽适配，以及 `375px` 移动端零横向溢出与顺畅抽屉导航。

### Modified Capabilities

## Impact

- 契约与后端：`internal/contracts/{types_intraday.go,types_stocks.go}`、`frontend/src/contracts/types.ts`、`internal/intraday/history.go`、`internal/stocks/{ledger.go,performance.go,portfolio.go}` 及对应单测。
- 前端共享原语与壳层：`frontend/src/components/ui/{InfoTip,DatePopover,nyseHoliday}*`、`frontend/src/components/layout/**`、`frontend/src/styles.css`。
- 前端业务页面：`frontend/src/features/{statistics,analytics,history,entry,journal,stocks,settings}/**` 及回归套件 `frontend/src/features/regression/hardreview-r1.mjs`。
