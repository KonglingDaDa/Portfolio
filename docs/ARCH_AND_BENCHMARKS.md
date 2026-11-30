# 开源标杆调研、技术栈选型与全模块架构蓝图

> 更新时间：2026-11-30
> 调研方法：Exa 官方文档/基准测试 + AnyAPI（GitHub / Reddit / Hacker News / X 四社区交叉核验）+ DeepWiki 源码拆解。

---

## 一、可借鉴的核心开源项目对标清单

### 1. Go 桌面与轻量金融代表作（解答用户印象中的 Go 项目）
- **`ArvinLovegood/go-stock`（8,309★，Go + Wails v2 + Vue 3 + TradingView Lightweight Charts + ECharts + `modernc.org/sqlite`）**：中文社区最火的开源本地股票与 AI 分析桌面软件。底层并非用纯 Go 硬画按钮，而是 **Go 高性能后端 + 系统轻量 WebView / Web 图表 + 纯 Go SQLite 单文件库**，兼顾了极速启动、单文件分发与顶级金融交互图表。
- **为什么不采用纯 Go 原生 GUI（`fyne-io/fyne` 28.8k★ / `gioui/gio` / `maxence-charriere/go-app` WASM）**：
  - 经查证 Fyne 官方 Issue (`#21` / `#2228` / `#2506`) 与 2026 年五框架实测基准：纯 Go 自绘控件**不支持可编辑图文混排（无法截图 `Ctrl+V` 贴进复盘笔记）**，且缺乏成熟金融交互图表库（SVG 转图缩放即卡顿数秒，百万行列表峰值内存反超 1.4GB）。因此金融图表与类 Notion 富文本编辑器必须采用现代 Web 组件（React + Lightweight Charts + TipTap/BlockNote），而后端与本地存储用 **Go + SQLite** 提供极致轻量与速度。

### 2. 日内/期货复盘日志与本地股票组合开源标杆
| 借鉴领域 | 标杆开源仓库 | 核心借鉴价值（取其精华、避其短板） |
| :--- | :--- | :--- |
| **期货成交聚合与深度分析** | **`LuxAlgo/trade-journal`** (MIT, SQLite) | 借鉴其 `executions → flat-to-flat round-trip` 聚合状态机（妥善处理分批加减仓与反手拆单）、Planned R vs Realized R、双维交叉热力矩阵（Cross-Analysis）与导入批次一键回滚机制。 |
| **期货 NQ/ES 时区与违纪检测** | **`AshutoshShah/trade-journal`** (SQLite) | 借鉴其针对 `NQ/MNQ/ES/MES` 的美东时间 18:00 期货交易日切分（自动处理夏令时）及盘中异常行为自动识别（浮亏加码、超标仓位、浮盈变亏）。 |
| **Markdown / Notion 开放导出** | **`stop-loss-enjoyer/plainbook`** | 借鉴其 `YAML Frontmatter + Markdown 正文 + shots/ 本地图片目录` 规范，天然兼容 Notion 导入与 Obsidian Dataview。 |
| **日内交易日志先驱（避坑参考）** | **`Eleven-Trading/TradeNote`** (987★) | 借鉴其日历复盘与规则满意度评分；但必须避开它「依赖重型 MongoDB、不支持手工录单 (#107)、不展示分批加仓 (#128)、不做 R 倍数」四大痛点。 |
| **本地股票投资组合管理** | **`wealthfolio/wealthfolio`** (9.4k★, SQLite) | 股票板块头号参考！借鉴其本地 SQLite 的 `accounts + assets + activities (13类标准流水) + holdings_snapshots` 模型，以及 `Dashboard / Holdings (含 FIFO 税批) / Performance / Income / Activities` 页面设计。 |
| **严谨会计现金流与收益归因** | **`portfolio-performance/portfolio`** | 借鉴其外部出入金（Deposit/Withdrawal）与内部买卖分红严格分离的时间加权收益率（TWR）与内部收益率（MWR/IRR）核算逻辑。 |

---

## 二、技术栈横向实测对比与架构选型

| 维度 | 推荐首选：Go 单二进制全栈（`Go + go:embed React/TS + modernc.org/sqlite`，可一键包壳 Wails v3） | 备选 A：Rust Tauri v2 + React/TS + SQLite | 备选 B：Python FastAPI + React/TS + SQLite | 纯 Go 自绘 GUI（Fyne / Gio / go-app） |
| :--- | :--- | :--- | :--- | :--- |
| **后端常驻内存** | **极低（8～19 MB）**，负载峰值 ~74 MB | 宿主 5～10 MB（独立 WebView 树共 142～352 MB） | 单进程 40～60 MB，多 worker 200+ MB | Fyne 空载 213 MB，大表峰值 1.4 GB |
| **冷启动与编译速度** | **启动 <35 ms**；增量编译 **1～3 秒** | 启动快，但 Rust 首次编译 ~39 分钟、增量慢 | 启动 0.5～1.5 秒；免编译但需配 `.venv` | 编译快，但手写复杂 UI 耗时极高 |
| **运行与交付形态** | **单个 ~18 MB 可执行文件**（零 Node/Python 环境依赖）；既可双击秒开无边框应用窗口/浏览器，又完美兼容服务器 `127.0.0.1` → `127.0.0.3` 映射，还随时可用 Wails v3 打包独立桌面安装包 | 独立桌面安装包小，但不便无桌面服务器直连，且 Linux WebKitGTK 旧版有剪贴板贴图 Bug | 适合重度依赖 `pandas`/`scipy` 量化回测场景，单机分发不如单二进制干净 | 图表卡顿、无法截图 `Ctrl+V` 混排编辑，**不推荐** |
| **金融计算精度** | `shopspring/decimal` 定点数 + SQLite WAL 事务，杜绝浮点误差 | `rust_decimal` + SQLite | Python `Decimal` + SQLite | 同 Go |

### 推荐技术栈清单（分层解耦架构）
1. **后端核心与存储层（Go 1.24+）**：
   - **Web / 本地服务层**：Go 标准库 `net/http`（或轻量路由 `chi`）+ `embed` 将前端静态产物编译进单一可执行文件；支持 `--open` 自动唤起本地独立应用窗口（Chrome/Edge `--app` 模式）或通过 **Wails v3** 封装原生桌面壳。
   - **数据库单真源**：**`modernc.org/sqlite`**（纯 Go 实现，免 CGO 跨平台编译零痛点），开启 `WAL` 模式与 `FOREIGN KEYS`，本地单文件 `state/ledger.db` + 本地截图附件仓 `state/attachments/`。
   - **金融定点数核算**：**`shopspring/decimal`**，所有价格、手数、合约乘数、手续费、R 倍数、FIFO 持仓成本均禁止使用二进制浮点数（`float64` 仅在最终图表渲染序列化时转换）。
   - **AI 翻译与复盘引擎**：标准 OpenAI 兼容流式客户端（SSE），对接本地网关或用户自配 API Key，强制 JSON Schema 结构化输出校验。
2. **前端交互与可视化层（React 19 + TypeScript + Vite）**：
   - **UI 与样式底座**：**Tailwind CSS + shadcn/ui（Radix UI 无障碍原语）**，定制专业金融深色/亮色双主题，全局数字强制 `tabular-nums`。
   - **双图表引擎（精准分工）**：
     - **TradingView `lightweight-charts`**（仅 ~40KB）：负责 K 线复盘图、买卖开平仓打点、止损/目标位画线、资金净值曲线（Equity Curve）与水下回撤副图；
     - **Apache ECharts（按需引入）**：负责**近 100 单盈亏比（R 倍数）正负柱状+滚动均值组合图**、月度收益日历热力图、2D 交叉分析热力矩阵、MAE/MFE 四象限散点图、股票持仓分布环形/矩形树图。
   - **多表格与富文本贴图编辑器**：
     - **TanStack Table v8**：支撑复盘日志多工作表视图、汇总表穿透、交易历史多维筛选排序与虚拟滚动；
     - **TipTap（或 BlockNote）**：支撑类 Notion 块级复盘笔记，原生支持**截图 `Ctrl+V` 一键粘贴落盘到本地 `state/attachments/`**，并双向无损转换标准 Markdown / Notion 导入包。

---

## 三、全站 9+1 页面完整模块架构（含未截图 7 页补全设计）

### 顶层导航布局
- **品牌头**：`Portfolio` / `Investment & Trading`
- **全局顶栏**：面包屑 | 账本/工作表选择器 | `R | $` 全局单位切换 | 日期区间/月份选择器 | 专注模式开关 | 亮/暗主题切换
- **第一板块：日内交易（核心重点，置顶）**
  1. **统计总览**：4 大核心 KPI（净盈亏、去平保胜率、实际盈亏比、盈利因子 Profit Factor）+ **累计盈利曲线（含“剔除违纪/Scalp 对比虚线”与水下回撤图）** + **近 100 单盈亏比（R 倍数）逐单分布图** + **月度复盘日历热力图（守纪日 vs 违纪日对比，点击进当日复盘）**。
  2. **交易录入** *(补全设计)*：「手工极速录单（支持首仓+多次分批加减仓动态行、自动查品种表乘数算 1R 与净盈亏、5 项入场纪律勾选、贴截图）」+「券商交割单 CSV 导入向导（支持 IBKR/Tradovate/NinjaTrader/TradingView 列映射、预览聚合结果、批次一键回滚）」。
  3. **复盘日志**：
     - **汇总工作表模式（你要求的新增核心）**：顶部支持**新建/重命名/分组多个独立表格页（Workbook Sheets）**，表内展示日期、星期、时间、品种、方向、Setup、盈亏金额、**盈亏比 (R)**、纪律评级、笔记摘要与缩略图；点击任意行滑出或进入完整单日/单笔复盘页；右上角支持**一键导出当前表或单篇记录为 Markdown / Notion 格式包**。
     - **单日深度复盘视图（吸收原图 6 大章节精华并修掉所有排版缺陷）**：`01 当天总览`（Executive Summary + EDGE/DANGER/EXECUTION 三卡 + 盘面分阶段叙事卡）→ `02 关键交易`（My Review 与 BTC 官网复盘图同屏对照 + **AI 双语自动翻译抽屉** + 逐笔加减仓时间线）→ `03 交易执行` → `04 行为纪律`（错误标签 + **近 10 日坏习惯复发条** + **6 项红线距离仪表**）→ `05 复盘结论`（What Worked / Didn't + 下日可执行公式 + **Al Brooks 原书章节双页码对照卡**）→ `06 随手记`（自由贴图块笔记）。
  4. **深度分析** *(补全设计)*：定位「为什么盈利因子偏低」的诊断台——**双维交叉热力矩阵**（如 `交易时段 × 市场周期`、`Setup × 顺逆纪律`）、**MAE/MFE 最大浮亏浮盈散点图**（诊断止损过窄或过早止盈）、持仓时长与多空胜率拆解、违纪代价（Tilt Cost）量化统计。
  5. **交易历史** *(补全设计)*：全量已聚合交易（Round-trips）与底层原始成交腿（Executions）双层审计表，支持多条件组合过滤、批量补打标签、查看导入批次与导出 CSV/Markdown。
- **第二板块：股票投资（借鉴 Wealthfolio + Portfolio Performance 补全设计）**
  6. **股票总览**：组合总净值、持仓市值、现金水位、当日与累计收益、净值 vs 基准指数（`SPY` / `QQQ`）对比曲线、行业/标的权重环形图与仓位集中度预警。
  7. **持仓明细**：`当前持仓 (Open) / 已清仓 (Closed)` 切换表，含股数、FIFO/均价成本、现价、浮动盈亏、仓位占比、计划止损位/目标位距离；点击行展开 FIFO 税批（Tax Lots）与个股买卖打点图。
  8. **收益分析**：时间加权收益率（TWR）与资金加权收益率（IRR）、月度收益日历热力图、收益归因瀑布图（净入金 vs 资本利得 vs 税后股息）、分标的盈亏贡献榜。
  9. **交易数据**：标准化股票会计流水台账（买入/卖出/分红/红利再投 DRIP/拆股 SPLIT/出入金/税费），支持券商对账单导入与现金余额零尾差校准。
- **底部全局入口**
  10. **设置与数据中心**：① **品种规格表管理**（内置 `GC=100`、`MGC=10`、`NQ=20`、`MNQ=2`、`ES=50`、`MES=5` 及常见美股，支持自定义新增/编辑乘数、Tick Size、默认手续费）；② **个人交易纪律红线阈值配置**（如单日最大连亏笔数、单笔风险上限、回撤停手线）；③ **Al Brooks 原书知识卡片库管理**；④ **AI 接口配置与整库备份/Notion·Markdown 批量导出**。

---

## 四、核心金融核算防坑红线（写入代码契约）
1. **品种乘数快照化**：期货交割单导入自动剥离月份后缀（如 `MESZ6 -> MES`）匹配根品种，且在生成交易记录时快照保存当时的 `multiplier`，防止日后改配置冲毁历史盈亏。
2. **期货跨夜盘交易日切分**：CME 期货统一按 `America/New_York` 18:00 切分 `trading_day`（自动兼容冬夏令时），避免夜盘交易错归前一日。
3. **分批加减仓聚合与锁定初始 1R**：同向加仓与分批止盈按 Flat-to-Flat 聚合为 1 笔完整交易（绝不拆成多笔虚增胜率）；`1R` 严格锁定入场初始止损风险，不因盘中移动保本而篡改分母。
4. **股票拆股与对账净额防漂移**：活动表独立记录券商实收实付 `net_amount` 校准现金，拆股事件按比例无损缩放历史批次股数与单位成本。
