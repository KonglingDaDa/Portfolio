# Design

## Context

背景见 `proposal.md`。现网主账本为 `SchemaVersion = 3`（`ledger.db`），行情缓存为 `state/klines.db`。备份恢复器 `restore.go` 在迁移旧快照前，先剔除新版表并逐字节比对旧表 `sqlite_schema`。自更新器 `updater` 通过 `HasActiveJobs` 拦截运行中的后台 AI 任务。

## Goals / Non-Goals

**Goals:**
- 保持 `v1`、`v2`、`v3` 备份表结构字节级兼容。落地 `SchemaVersion = 4` 五档平仓结果存储，并用单一纯函数统一全站胜率与连亏计算。
- 用纯 Go 与 React/TS 原生重建 `PA_Agent` 全部核心功能。修复原项目枢轴与拥挤度缺陷，确保源码 100% 通用脱敏。

**Non-Goals:**
- 不引入 Python 或 PyQt 进程，不连接 MT5 私有终端或任何实盘下单通道。
- 不把大体量的盘面快照与模型原始调试包写入 `ledger.db` 或主备份包。

## Decisions

### 1. Schema v4 独立表 `trade_close_outcomes` 与单一归类函数
- **选择**：在 `schema.sql` 新增 `-- schema v4: trade close outcomes` 区块，建立 `STRICT` 表 `trade_close_outcomes`，将 `SchemaVersion` 升至 `4`，并在 `restore.go` 注册 `version >= 4`。
- **放弃备选**：修改 `trades` 或 `trade_review_meta` 表结构。`migrateLegacySnapshot` 在迁移前比对旧表 DDL，改旧表会破坏历史备份恢复。独立新表既保护旧备份校验，又能随 `v4` 备份完整导入导出。
- **统一数学规则（`contracts.ClassifyCloseOutcome`）**：
  - `TAKE_PROFIT` 与 `TRAIL_PROFIT` 返回 `+1`。`STOP_LOSS` 与 `TRAIL_LOSS` 返回 `-1`。`BREAKEVEN` 返回 `0`。空值回退数值符号。
  - `analytics.stats` 单独维护真实净额 `total`、胜负分类和 `winSum/lossSum` 以及账面正负额 `grossGains/grossPain`。推保微亏手续费不会丢失净盈亏与期望值。
  - 连亏红线与连胜连亏遇到显式 `BREAKEVEN` 时保持当前计数不变。未标记零值单维持原清零逻辑，兼容存量测试基线。

### 2. 独立运行库 `state/pa_agent.db` 与流式任务代数
- **选择**：`internal/paagent` 打开独立 `pa_agent.db`（WAL + `STRICT` 表 `pa_agent_runs` 与 `pa_agent_followups`），存储 K 线快照、特征表、两阶段消息、结构化决策与追问记录。
- **并发与接口**：提供 `runs` 增删查、取消、`stream`（SSE）、`chat` 与 `context-preview` 接口。运行态接入 `router.go` 的 `HasActiveJobs` 防更新中断。
- **网关复用**：`internal/ai` 导出 `StreamCompletion`，直接复用加密密钥读取、防重定向、SSRF 校验与 `reasoning_content` 流解析。

### 3. 无缺陷几何特征引擎与两阶段动态挂载
- **特征预计算（`features.go`）**：
  - 从 `marketdata.Engine` 读取 `bar_count + 50` 根 K 线。未收盘棒单独记为 `forming_bar`，不混入 `K1..Kn` 已收盘序列。
  - 计算 `EMA20`、`ATR14` 及逐棒分类、实体影线比、收盘分位、`EMA` 缺口、重叠率、`ii/iii/ioi`、突破跟随与量比。
  - 修复原 `PA_Agent` 三处缺陷。摆动点排除首尾端点，回撤计算取最新确认枢轴（最小 `seq`）。拥挤度改用重叠均值、内包十字星占比与包络压缩比。
- **动态挂载（零流派硬编码）**：
  - 内置提示词只定义中性结构字段与价格单调性约束。
  - Stage 1 若返回 `wait` 则本地短路合成观望决策，并在紧邻前序挂单未击穿时保留延续画线。Stage 1 若返回 `proceed`，则检索本地 `memory_entries`（Top-6）与同品种已平仓单（Top-5）连同 `TradingPlaybook` 注入 Stage 2。
- **增量坐标平移（`incremental.go`）**：
  - 同品种周期新收盘 `1..10` 根且包含上轮 `K1` 锚点时，触发增量对齐。程序把旧 JSON 中的棒区间与 `K(\d+)` 统一加 `N`，发起 4 消息增量续写。

### 4. 前端工作台与二元决策树动画
- **布局与图表**：`#agent` 纳入宽屏 `dataPages`。`klineReplayModel.ts` 新增奇数棒 `#1, #3...` 标记、挂单与支撑阻力语义虚线，以及跳转 `#entry` 预填草稿。
- **决策树动画（`DecisionFlowCanvas.tsx`）**：使用 SVG 与 `requestAnimationFrame`（遵循 `prefers-reduced-motion`）绘制二元分叉有向图。图内包含未走虚线分支、贝塞尔粒子与终点脉冲。控件支持巡航播放、暂停、重播与点击查看详情。
- **隐私锁存（`zen_mode`）**：后端单向锁存 `zen_redacted = true` 脱敏账户金额。前端隐藏图表价格轴并将全部价位显示为 `••••`。

## Risks / Trade-offs

- **[Risk] 旧版备份恢复逐字校表结构** → **Mitigation**：不动 `v1..v3` 任何旧表文本，仅追加 `v4` 新表。同时用 `v0.1.0` 冻结兼容单测锁死校验。
- **[Risk] 模型偶发输出倒挂止损** → **Mitigation**：严格校验价格单调性。不合规时带错自动重试最多 2 次。重试仍失败则显式报错或降级观望，并留存原始响应。
- **[Risk] 切页断流或持续跟踪重复触发** → **Mitigation**：使用模块级 `agentStore` 跨页保持 SSE 订阅。每次新开页面默认关闭持续跟踪。

## Migration Plan

1. `db.Open` 在单事务内把 `v1..v3` 升级到 `SchemaVersion = 4` 并建立 `trade_close_outcomes`。存量交易默认空值且原始金额零变化。日志胜率统一对齐 `wins/(wins+losses)` 分母口径。
2. `paagent.New` 独立创建 `state/pa_agent.db`，与主账本互不影响。
