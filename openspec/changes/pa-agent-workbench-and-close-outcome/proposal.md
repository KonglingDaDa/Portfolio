# Proposal

## Why

当前系统仅按净盈亏正负号判定胜负。推保本交易一旦扣除手续费微亏，就会误算为亏损。这既压低胜率，还会误触连亏红线。同时侧边栏缺少独立的「盘面 Agent」读图工作台。用户无法在同一终端内完成快照定格、等待收盘、两阶段分析与决策树推演。本次变更补齐平仓结果五档胜率规则与通用脱敏的盘面 Agent 工作台。

## What Changes

- **新增平仓结果 5 选项与全站胜率单真源（Schema v4）**：
  - 新增 `trade_close_outcomes` 严格表（`SchemaVersion = 4`）。提供 `止盈`、`推盈`、`推损`、`止损`、`推保` 五个单选项。`v0.1.0` 至今的历史账本与备份包保持字节级兼容升级。
  - 统一胜负归类规则。`止盈` 与 `推盈` 计入盈利。`止损` 与 `推损` 计入亏损。`推保` 计入平保，不进入胜率分母，也不增加连亏计数。未标记存量单仍按净盈亏或 R 符号归类。交易录入、复盘日志、交易历史与深度分析全链路支持录入、展示与筛选。
- **新增独立「盘面 Agent」工作台（`#agent`）与纯 Go 引擎**：
  - 左侧日内导航新增 `盘面 Agent` 入口。运行记录存入独立的 `state/pa_agent.db`，不膨胀主账本备份。
  - 顶栏可切换公开行情或本地缓存、品种、周期与决策倾向。内置抗时区偏移的收盘倒计时与持续跟踪开关。支持全量两阶段分析与锚点对齐的增量分析。
  - 左侧基于 `lightweight-charts` 渲染 K 线、`EMA20` 与奇数棒号。自动叠加 `Entry / SL / TP1 / TP2` 与支撑阻力虚线。支持一键将挂单价位带入「交易录入」表单。
  - 右侧提供实时流与连续对话、决策卡片、决策树列表与分支动画图。同时支持历史逐帧流式回放与原始调试。
  - 运行时自动读取本地 `TradingPlaybook`、知识库与同周期历史案例。源码与公开仓库保持 100% 空白默认与流派中立脱敏。
- **Non-goals（明确不做边界，对齐 `docs/INTENT.md`）**：
  - 物理不接任何券商自动下单接口，不存交易密码，不跑后台高频 Tick 撮合。
  - 源码、提示词与测试不硬编码任何个人交易体系、私密书稿或特定流派家规。
  - 用户未手工保存前，不向 `trades` 实盘账本自动写入任何成交记录。

## Capabilities

### New Capabilities
- `close-outcome-and-win-rate`: 提供已平仓交易五档平仓结果存储、历史兼容升级、统一胜率核算与跨页筛选。
- `pa-agent-workbench`: 提供独立盘面 Agent 工作台、确定性几何特征、两阶段与增量分析、决策树推演及回放。

### Modified Capabilities

## Impact

- **契约与存储**：更新 `internal/contracts`、`frontend/src/contracts`、`internal/db`（`SchemaVersion = 4`）与 `restore.go`。新增 `state/pa_agent.db`。
- **后端模块**：更新 `intraday`、`analytics`、`journal`、`ai` 与 `server/router.go`。新增 `internal/paagent` 包。
- **前端模块**：更新 `layout`、`trade`、`charts` 及日内 5 页。新增 `frontend/src/features/agent/`。
- **外部依赖**：零新增第三方重依赖，复用 `modernc.org/sqlite`、`shopspring/decimal` 与 `lightweight-charts 5`。
