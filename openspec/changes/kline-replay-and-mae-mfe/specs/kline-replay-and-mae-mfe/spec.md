## ADDED Requirements

### Requirement: Isolated Derived K-Line Database with Public Fetch and Universal CSV Import
系统 SHALL 在 `state/klines.db` 中独立存储多周期 OHLCV K 线缓存（支持 `1m`、`5m`、`15m`、`1h`、`4h`、`1d`），不修改 `ledger.db` 表结构且不将 `klines.db` 纳入备份压缩包。系统 SHALL 提供 `POST /api/v1/marketdata/fetch` 按需拉取公开行情、`POST /api/v1/marketdata/import-csv` 导入通用 OHLCV CSV（兼容 TradingView、MT5、NinjaTrader 与标准 CSV 表头）及 `GET /api/v1/marketdata/klines` 查询 K 线与定点数 `EMA20`；公开拉取 MUST NOT 覆盖已存储的 `CSV` 来源 K 线。

#### Scenario: 导入通用 CSV 与公开拉取合并且备份体积不受影响
- **GIVEN** 空实例已录入日内期货或美股交易
- **WHEN** 用户先通过 `POST /api/v1/marketdata/import-csv` 导入一段 `5m` CSV K 线，再调用 `POST /api/v1/marketdata/fetch` 拉取重叠时间窗的公开行情，随后下载整包备份 `.zip`
- **THEN** `GET /api/v1/marketdata/klines` MUST 返回升序排列的 K 线与 `EMA20` 序列，重叠时间戳保留 `CSV` 来源数据（`kept_csv > 0`），且导出的备份 `.zip` 条目中 MUST NOT 包含 `klines.db`。

### Requirement: Deterministic Hold-Window MAE and MFE Auto-Backfill
系统 SHALL 提供 `POST /api/v1/marketdata/backfill-excursions` 接口，基于交易 `[opened_at, closed_at]` 持仓窗口内的最细可用 K 线与已记录成交价，使用 `shopspring/decimal` 精确计算 `mae_price`、`mfe_price`、`mae_r` 与 `mfe_r`。当 `overwrite_existing` 未开启时，系统 MUST 跳过已具备完整 `mae_price` 与 `mfe_price` 的交易；更新交易时 MUST 同步递增修订号。

#### Scenario: 为缺失偏离极值的多空交易自动回填 MAE 与 MFE
- **GIVEN** 账本存在未填写 `mae_price/mfe_price` 的做多与做空已平仓交易（含设置了 `initial_stop_price` 的分批与快速交易），且 `klines.db` 已有对应时段的分钟 K 线
- **WHEN** 调用 `POST /api/v1/marketdata/backfill-excursions`（`overwrite_existing=false`）后再次重复调用同一请求
- **THEN** 首次调用 MUST 准确写入每笔交易持仓窗口内的最不利价 `mae_price`、最有利价 `mfe_price` 及按首仓 `1R` 分母计算的 `mae_r / mfe_r`；第二次调用 MUST 幂等跳过已填充交易（`updated = 0`）。

### Requirement: Interactive K-Line Trade Replay UI with Privacy Redaction and AI Session Evidence
系统 SHALL 在复盘日志日视图（`DayView`）与单笔交易详情（`TradeDrawer` 及 `TradeDetailPanel`）中提供基于 `lightweight-charts` 的交互式 K 线回放卡片，展示蜡烛图、成交量、可选 `EMA20`、开平仓分批成交标记及入场/出场/止损/目标水平线，并提供拉取行情、导入 CSV 与一键回填 `MAE/MFE` 操作入口。开启 `zen_mode` 时，图表与图例 MUST 隐藏所有明文价格刻度与金额；单日 AI 诊断在存在当日日内 K 线时 MUST 解锁客观盘面阶段分析。

#### Scenario: 复盘页与单笔详情回放买卖点并在隐私模式下脱敏
- **GIVEN** 某交易日存在分批成交记录及对应周期的本地 K 线数据
- **WHEN** 用户在复盘日视图与单笔复盘抽屉查看 K 线回放、点击一键回填 `MAE/MFE`，随后开启右上角隐私模式（`zen_mode=true`）
- **THEN** 图表 MUST 渲染 K 线序列与买卖标记并刷新单笔 `MAE/MFE` 指标；切换 `zen_mode=true` 后图表区域与浮层文本 MUST NOT 暴露任何真实成交价或 K 线明文价格。
