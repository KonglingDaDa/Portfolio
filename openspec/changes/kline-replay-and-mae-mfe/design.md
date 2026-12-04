# Design: Universal K-Line Replay, MAE/MFE Auto-Backfill & Agent Chart Foundation

## Architecture Overview

本设计在纯 Go 单体与 SQLite 架构上构建普适中立的多周期行情引擎。模块只呈现客观 K 线、成交点位与定点数极值，不绑定特定流派且无后台常驻推流。同时，后端 `internal/marketdata` 与前端 `KlineReplayCard` 直接作为下一阶段原生内嵌 `PA_Agent` 独立工作台的共享底座。

### 1. 独立派生存储与多源摄取（`internal/marketdata`）

- **存储隔离**：`Engine` 在 `stateDir` 下独立打开 `klines.db`（开启 WAL 与 `STRICT` 表，主键 `(symbol, interval, open_time)`）。服务退出与测试清理时通过 `Close()` 释放句柄，确保 Windows 临时目录正常回收。`settings/backup.go` 不读取 `klines.db`，备份包零膨胀。
- **符号归一与公开拉取**：期货月份合约（如 `MESZ6`）自动归一到根代码 `MES` 查询，也允许显式传 `provider_symbol`。内置免密 Yahoo Chart v8 适配器，支持主力期货（`MES/MNQ/MGC/ES/NQ/GC/YM/RTY/CL`）、黄金加密（`XAUUSD/BTCUSD`）及美股代码。请求 `4h` 时自动拉取 `1h` K 线并按定点数聚合成 4 小时棒。
- **通用 CSV 与防覆盖**：流式解析限制 `16 MiB / 200,000` 行，自动兼容 TradingView、MT5、NinjaTrader 与通用表头。无偏移时间默认按传入时区（默认 `America/New_York`）转为 UTC 秒。库内 `source='CSV'` 记录默认受保护，公开源刷新遇到同时间戳 `CSV` 记录时跳过并计入 `kept_csv`。

### 2. 定点数 EMA20 与 MAE / MFE 精确回填核算

- **后端定点数指标**：`GET /api/v1/marketdata/klines` 升序返回 K 线，并由后端用 `shopspring/decimal` 算出 `EMA20` 序列。
- **持仓窗口重叠规则**：对已平仓且 `closed_at > opened_at` 的交易，优先选取覆盖持仓窗口的最细可用周期（`1m -> 5m -> 15m -> 1h -> 1d`）。重叠 K 线与账本成交价共同参与比较。计算结果绝不窄于真实成交价。
- **首仓 1R 一致性**：严格复用账本 `1R` 分母口径。分批交易取首笔开仓腿算 `1R`，快速交易取入场均价与总手数算 `1R`。做多取最低 `low` 为 `mae_price`、最高 `high` 为 `mfe_price`，做空反之。写入时在单事务内更新 `trades` 并递增 `trade_review_meta.revision`。

### 3. 客观盘面阶段证据与隐私模式（`zen_mode`）保护

- **解锁 `market_phases`**：当本地存在当日日内 K 线时，后端按交易时段生成客观 `market_session_bars` 统计摘要并注入 `diagnose-day`。隐私模式自动剥离所有价格字段，仅保留涨跌幅与根数，安全支撑阶段诊断。
- **前端图表与隐私联动**：`KlineReplayCard` 支持日视图点击交易自动缩放与单笔抽屉内嵌查看。开启 `zen_mode` 时，纵轴刻度、十字光标浮层与价格线标签全部脱敏为 `••••`，仅展示相对涨跌幅与 `R` 倍数。

### 4. 与下一阶段「独立盘面 Agent（PA_Agent 原生内嵌）」的衔接边界

- 下一阶段将在左侧导航新增独立页面 `盘面 Agent`（`#agent`），直接复用 `/api/v1/marketdata/*` 与 `KlineReplayCard` 组件。工作台将补齐等待收盘、两阶段诊断决策、增量分析、决策树动画与连续对话。公开源码保持 100% 通用零私人数据。
