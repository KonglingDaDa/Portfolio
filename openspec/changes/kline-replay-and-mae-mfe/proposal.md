# Why

当前平台具备完整的成交流水核算与复盘文字记录，但缺少客观 K 线行情底座：
1. **复盘缺少真实盘面回放**：用户导入交割单后只能查看数字或手动贴图。页面无法直接展示买卖点落在哪根 K 线上。
2. **导入交易普遍缺失 MAE 与 MFE**：多数券商交割单不含持仓期间极值价格。深度分析页的偏离散点图与单笔价格标尺因此留空。
3. **单日复盘缺少原始盘面证据**：未粘贴外部解说时，AI 诊断缺乏客观行情数据。系统因此跳过盘面阶段生成。
4. **盘面 Agent 缺少行情底座**：后续内嵌 `PA_Agent` 工作台，需先建好本地 K 线库与画线组件。

## What Changes

1. **独立派生 K 线缓存库（`internal/marketdata/` · `state/klines.db`）**：
   - 建立与 `ledger.db` 物理分离的 `klines.db` SQLite 缓存库。整包备份体积保持零增长，账本 `SchemaVersion = 3` 不变。
   - 提供 `GET /api/v1/marketdata/klines`、`POST /api/v1/marketdata/fetch`、`POST /api/v1/marketdata/import-csv`、`GET /api/v1/marketdata/status` 与 `DELETE /api/v1/marketdata/klines` 接口。
   - 支持按需免密拉取 Yahoo Finance 多周期行情（`1m/5m/15m/1h/4h/1d`），内置主力期货与常见标的符号映射。同时支持导入 TradingView、MT5、NinjaTrader 与通用格式 OHLCV CSV，且手工导入数据不被公开源覆盖。
2. **持仓窗口 MAE / MFE 定点数自动精算回填（`POST /api/v1/marketdata/backfill-excursions`）**：
   - 后端按交易开平仓时间窗口匹配最细粒度本地 K 线，用 `shopspring/decimal` 精确算出 `mae_price`、`mfe_price`、`mae_r` 与 `mfe_r`。
   - 默认仅补全缺失极值的已平仓交易，不覆盖用户手填值。更新时同步递增交易修订号。
3. **客观盘面阶段摘要解锁 AI `market_phases`**：
   - 单日 AI 诊断自动读取当日已缓存 K 线的分时段统计摘要。普通与隐私模式均可生成真实的盘面阶段演变。
4. **复盘日志与单笔详情交互式 K 线回放**：
   - 用 `lightweight-charts 5` 构建通用 `KlineReplayCard` 组件。图表绘制蜡烛图、成交量、可选 `EMA20`、买卖箭头及止损目标线。
   - 组件同时嵌入复盘日视图与单笔详情面板，支持点击交易聚焦区间。开启 `zen_mode` 时自动隐藏价格刻度与明文价位。
   - 组件预留挂单画线与快照接口，供下一阶段侧边栏独立「盘面 Agent」工作台直接复用。

## Impact

- **Owned Paths**：`internal/contracts/`、`internal/marketdata/`、`internal/ai/`、`internal/server/`、`frontend/src/contracts/`、`frontend/src/components/charts/`、`frontend/src/features/journal/`、`frontend/src/features/history/`、`frontend/e2e/`。
- **Schema & Backup Compatibility**：核心 `ledger.db` 保持 `SchemaVersion = 3` 零表结构改动，`klines.db` 独立存放于 `state/` 且不打入备份 ZIP。
