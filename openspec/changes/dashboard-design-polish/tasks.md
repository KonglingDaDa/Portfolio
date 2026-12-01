# Tasks

## 0. Group 0：契约扩展与共享无障碍 UI 原语基线（主干先行）

- **独占目录**：`openspec/changes/dashboard-design-polish/**`、`internal/contracts/**`、`frontend/src/contracts/**`、`frontend/src/components/ui/{InfoTip.tsx,infoTip.css,DatePopover.tsx,datePopover.css,nyseHoliday.ts}`
- **不许碰**：业务模块 `internal/{intraday,stocks,analytics,journal}/**` 与 `frontend/src/features/**`
- [x] 0.1 扩展 `internal/contracts/types_intraday.go`（`HistoryFilter.StatsOnly`、`HistorySummary` 与 `HistoryResult.HistorySummary`）及 `internal/contracts/types_stocks.go`（`HoldingPosition.TaxWithheld`、`StockContribution.TaxWithheld`），运行 `go generate ./...` 同步 `frontend/src/contracts/types.ts` 并通过 `go test ./internal/contracts/...` 验证契约一致性
- [x] 0.2 实现共享无障碍深色浮层组件 `frontend/src/components/ui/InfoTip.tsx`（配 `infoTip.css`，支持悬停、键盘 `:focus-visible`、`Escape` 与滚动关闭及视口防溢出夹逼）、轻量同色系日期/月份/区间弹出面板 `DatePopover.tsx`（配 `datePopover.css`）及美股法定/临时休市日判定函数 `nyseHoliday.ts`，运行 `cd frontend && npm run typecheck` 与 `./scripts/verify.sh` 验证零编译与类型错误

## 1. 工作包 W1：全局壳层、侧栏脉搏、移动端抽屉导航、按页宽窄容器与设置中心（并发前端）

- **独占目录**：`frontend/src/components/layout/**`、`frontend/src/styles.css`、`frontend/src/features/settings/**`
- **不许碰**：`internal/**`、`frontend/src/contracts/**`、`frontend/src/components/ui/**` 及其他 `frontend/src/features/**`
- **依赖**：Group 0
- [ ] 1.1 升级 `AppLayout.tsx`、`shell.css` 与 `styles.css`：将顶栏原生月份/日期框替换为 `MonthFieldPopover` / `DateFieldPopover`；在 `#journal` 路由隐藏误导性的「全部实盘合并」伪选项；建立表单配置页（`#entry`、`#settings` 限宽 `78rem`）与看板列表页宽屏延展的分宽布局并与顶栏对齐；将常规 `lucide-react` 图标统一收敛至 `16px` 与 `stroke-width: 1.5`；将 `≤48rem` 移动端导航改造为带遮罩的模态抽屉浮层（支持点击遮罩、路由切换与 `Escape` 关闭，不顶飞顶栏），通过 `cd frontend && npm run typecheck` 验证
- [ ] 1.2 升级 `QuantPulse.tsx` 与 `#settings`（`settings/**`）：接入 `isNYSESessionDay` 识别美股节假日休市（不再误报 `RTH LIVE`），取消 `zen_mode` 下对 `R` 值的 `••` 误遮罩；修正 `AIPrefsPanel.tsx` 过期浅色主题文案，将 `settings/index.tsx` 冗长页头说明收纳进 `InfoTip`，优化 `BackupPanel` 同行卡片高度均衡、`375px` 下 `.st-tabs` 折行网格及 `StockPrefsPanel` 行情覆盖条的形状/高度双编码，运行 `./scripts/verify.sh` 全绿验证

## 2. 工作包 W2：交易历史实盘口径与全量汇总、股票标的预扣税及未开盘月份诚实度（并发后端）

- **独占目录**：`internal/intraday/**`、`internal/stocks/**`、`internal/analytics/**`
- **不许碰**：`internal/contracts/**`、`frontend/**` 及其他后端包
- **依赖**：Group 0
- [ ] 2.1 升级 `internal/intraday/history.go`：支持 `stats_only=true` 查询参数（当 `workbook_id` 为空时仅统计未归档且 `include_in_stats = 1` 的工作表），并在 `listTrades` 中以 `shopspring/decimal` 精确计算全量匹配集合的 `HistorySummary`（不受分页 `limit/offset` 截断），补充 `internal/intraday` 单元测试并通过 `go test -race ./internal/intraday/...` 验证
- [ ] 2.2 升级 `internal/stocks/{ledger.go,performance.go,portfolio.go}`：按仓位与标的累计预扣税 `TaxWithheld` 写入 `HoldingPosition` 与 `StockContribution`；修复新自然月尚无当月收盘价或交易流水时被平推估值标记为 `0%` 月收益的缺陷（未观测月份 `ReturnPct` 返回 `nil`），补充 `internal/stocks` 单元测试并通过 `go test -race ./internal/stocks/... ./internal/analytics/...` 验证

## 3. 工作包 W3：日内统计总览 (#overview) 与深度分析 (#analytics) 看板精修（并发前端）

- **独占目录**：`frontend/src/features/statistics/**`、`frontend/src/features/analytics/**`
- **不许碰**：`internal/**`、`frontend/src/contracts/**`、`frontend/src/components/**` 及其他 `frontend/src/features/**`
- **依赖**：Group 0
- [ ] 3.1 修复 `#overview` 与 `#analytics` 数据诚实度与显著性：在 `EdgeCards.tsx` 与 `analytics/index.tsx` 的 `R` 模式下统一使用 `valid_r_count` 作分母与总计笔数；对 `<5` 笔小样本排行与矩阵格做置灰降权并标 `n=X`，消除零天数假 `$0.00` 并将日历未来日期静默留白；解耦日历浏览月份与全局统计区间（空月默认展示最近有交易月）；降低健康盈利日底色饱和度并强化 `F` 违纪日（含违纪盈利日）边框标记，将盈利因子圆弧替换为带 `1.0` 保本刻线的水平子弹条，补齐胜负条、散点图与中性徽章去彩的无障碍双编码，通过 `cd frontend && npm run typecheck` 验证
- [ ] 3.2 优化 `#overview` 与 `#analytics` 首屏布局、零废话浮层与窄屏手势：精简 `IntradayFilterBar` 为单行并调优图表与日历格高度使 `1440×900` 首屏完整容纳 KPI、收益回撤主图与整月日历；在 `MaeMfeCard` 右栏未选中时默认展示异常交易 Top 5 快览消除空白洞；将两页共 19 处常驻说明长句收纳进 `InfoTip` 并删除已过时的工作表免责横幅；补齐 `StructureCards` 左轴紧凑金额格式、统一深色图表浮层、窄屏日历格防溢出及图表 `touch-action: pan-y`，运行 `./scripts/verify.sh` 全绿验证

## 4. 工作包 W4：交易历史 (#history)、交易录入 (#entry) 与复盘日志 (#journal) 精修（并发前端）

- **独占目录**：`frontend/src/features/history/**`、`frontend/src/features/entry/**`、`frontend/src/features/journal/**`
- **不许碰**：`internal/**`、`frontend/src/contracts/**`、`frontend/src/components/**`、`frontend/src/features/statistics/**` 及其他目录
- **依赖**：Group 0
- [ ] 4.1 升级 `#history` 与 `#entry`：在 `workbookId === null` 时默认传 `stats_only: true` 并新增「含模拟/演练表」筛选开关，将汇总条绑定至后端全量 `history_summary`；用 `DateRangePopover` / `DateFieldPopover` 替换历史筛选栏双原生日期框（保留录入表单秒级 `datetime-local`）；将两页静态长副标题与卡片规则说明收纳进 `InfoTip`（完整保留 38 项交易档案与动态风控告警），通过 `cd frontend && npm run typecheck` 验证
- [ ] 4.2 升级 `#journal`（`journal/**`）：修复 `375px` 窄屏下 `.jr-lesson` 未折行导致教训输入框被挤压至 `47px` 的缺陷；将单日复盘 `PnLSequence` 升级为绕零轴正上负下双向柱，为 `TradeLineStrip` 触线格补齐非颜色符号，将错误列表整行粉底改为底部 `3px` 占比条；将页头与红线仪表下重复静态规则句收纳进 `InfoTip` 并优化窄屏章节/工作表导航折行（完整保留 6 章节复盘正文与笔记），运行 `./scripts/verify.sh` 全绿验证

## 5. 工作包 W5：股票总览 (#stocks-overview)、持仓明细 (#stocks-holdings) 与股票公共层精修（并发前端）

- **独占目录**：`frontend/src/features/stocks/{OverviewPage.tsx,HoldingsPage.tsx,HoldingDossier.tsx,StockCommandBar.tsx,StockSparkline.tsx,StockPriceRuler.tsx,index.tsx,ui.tsx,stocks.css,lib/**}`
- **不许碰**：`frontend/src/features/stocks/{PerformancePage.tsx,ActivitiesPage.tsx,ActivityEditor.tsx,ImportWizard.tsx,useActivityDraft.ts,charts.tsx,TimeChartHost.tsx,StockTimeChart.tsx,EChartHost.tsx}` 及其他模块
- **依赖**：Group 0
- [ ] 5.1 修复股票总览、持仓明细与加载器诚实度：升级 `stocks/lib/hooks.ts` `useLoader` 保留切换期间旧数据并施加 `.pf-stale` 半透明过渡；修复 `HoldingsPage` 汇总带合并在仓与已清仓累计已实现及股息、区分「持仓今日变动（附基准日）」、零股息标 `—` 并统一精度、补齐手动价/自动价形状双编码与 `StockSparkline` 末点圆点；修复 `OverviewPage` `SignalsCard` 跨账户合并漏报未设计划缺陷，新增单日涨跌 `>5%` 异动与现金低于下限预警（附快捷「记入金」入口），统一超额收益标注与收盘估值日提示，通过 `cd frontend && npm run typecheck` 验证
- [ ] 5.2 优化股票首屏断点、日期弹层、零废话收纳与 `375px` 防溢出：用 `DateRangePopover` 替换 `StockCommandBar` 原生日期框；在 `stocks.css` 为 `.pf-page` 补 `minmax(0, 1fr)` 并允许遥测胶囊与分段条自适应折行，彻底消除 `375px` 横向溢出；将 `.pf-kpi-band-6` / `.pf-sumband` / `.pf-cashband` 单行断点调至 `64rem` 使 `1440×900` 首屏保持紧凑单行，优化选中态内环与 `3px` 权重条，并将两页常驻说明长句收纳进 `InfoTip`，运行 `./scripts/verify.sh` 全绿验证

## 6. 工作包 W6：股票收益分析 (#stocks-performance)、交易数据 (#stocks-activities) 与图表宿主精修（并发前端）

- **独占目录**：`frontend/src/features/stocks/{PerformancePage.tsx,ActivitiesPage.tsx,ActivityEditor.tsx,ImportWizard.tsx,useActivityDraft.ts,charts.tsx,TimeChartHost.tsx,StockTimeChart.tsx,EChartHost.tsx}`
- **不许碰**：`W5` 名下股票文件及其他模块
- **依赖**：Group 0
- [ ] 6.1 修复 `#stocks-performance` 与 `#stocks-activities` 口径与交互缺陷：在 `IncomeCard`「按标的」拆分中纳入 `DRIP`（超过 6 个标的归并「其他」）并与标题 TTM 口径对齐，准确标注税前股息与预扣税；在 `MonthlyMatrix` 中对未观测月份（`return_pct == null`）渲染 `—` 而非 `0.0% MTD`；统一顶部年化与风险表 `CAGR` 及 `TearSheetHero` 无障碍标签；将 `ActivitiesPage` 汇总条「买入」与「卖出」拆分为独立筛选状态消除同时高亮 Bug，通过 `cd frontend && npm run typecheck` 验证
- [ ] 6.2 消除收益页卡片空洞、压平热力微幅噪音并统一图表浮层：在 `Bridges` 下方默认折叠重复的 7 行明细表（常驻保留对账尾差行）消除与右卡的 `246px` 高低差；移除 `charts.tsx` `divergingColor` 中放大微小涨跌的 `Math.sqrt` 映射并将 ECharts 浮层统一为深色高对比样式，修正 `ContributionCard` 负向轴刻度；移除 `TimeChartHost.tsx` 画布原生 `title` 遮挡并补齐 `touch-action: pan-y` 与 `vertTouchDrag: false`；将两页常驻说明长句收纳进 `InfoTip`，运行 `./scripts/verify.sh` 全绿验证

## 7. 工作包 W7：全量合并收口、多视口 Playwright 端到端回归套件与独立终审验收（集成）

- **独占目录**：`frontend/src/features/regression/hardreview-r1.mjs` 及全仓合并验收
- **依赖**：W1、W2、W3、W4、W5、W6
- [ ] 7.1 将 W1～W6 分支合并回主干并在 `frontend/src/features/regression/hardreview-r1.mjs` 新增 `T09` 回归测试组（验证实盘/模拟工作表口径一致性、`R` 模式期望值分母、股票跨页已实现与 DRIP 被动收入口径、Stale 平滑过渡、`InfoTip` 与 `DatePopover` 键盘/鼠标交互，以及 `3440 / 1440 / 375` 三视口零横向溢出与首屏高度），运行 `./scripts/verify.sh` 与 `./scripts/verify-e2e.sh` 全部通过
- [ ] 7.2 启动全新零历史会话的独立 `HardReview · GPT-6 Astra` 完成收口审查并清零所有 P0/P1/P2 发现，热重启本地 `127.0.0.1:8791` 服务完成真机实测

## Workflow follow-up

- 待用户验收确认后，按需执行 `openspec archive dashboard-design-polish` 归档本次规格变更。
