# Tasks: Universal K-Line Replay, MAE/MFE Auto-Backfill & Release v0.1.2

## 1. Signed Release v0.1.2 & Contracts
- [x] 1.1 将工程版本号升至 `v0.1.2`，通过全量验证并推送触发 GitHub Actions 三端交叉编译签名发版
- [x] 1.2 立项 `openspec/changes/kline-replay-and-mae-mfe/`，新增 `internal/contracts/types_marketdata.go` 与 `frontend/src/contracts/api.ts` 接口定义并运行 `go generate ./internal/contracts`

## 2. Backend Marketdata Engine & Excursion Math (`GPT-6 Astra`)
- [ ] 2.1 实现 `internal/marketdata/`：独立 `state/klines.db`（WAL + `STRICT` 表 + `Close()` 生命周期）、Yahoo 多周期免密拉取（含主力期货符号映射与 `4h` 定点数聚合）、通用 OHLCV CSV 流式解析导入（TradingView / MT5 / NinjaTrader / 标准表头，`CSV` 来源防覆盖保护）与定点数 `EMA20` 计算
- [ ] 2.2 实现 `POST /api/v1/marketdata/backfill-excursions` 持仓窗口 `MAE/MFE` 定点数精算回填（遵守首仓 `1R` 不变量与修订号递增），并在 `internal/ai` 与 `internal/server` 接入当日客观 K 线分时段摘要以解锁 `market_phases`（含 `zen_mode` 价格脱敏），跑通 `go test -race ./...`

## 3. Frontend Interactive K-Line Replay & Backfill UI (`Opus 5.5 xhigh`)
- [ ] 3.1 实现通用 `KlineReplayCard`（`lightweight-charts 5` 蜡烛图 + 成交量副图 + `EMA20` 开关 + 分批买卖箭头 + 止损/目标/入出场价格线 + 周期切换 + 公开源拉取与 CSV 导入弹窗 + 一键回填 `MAE/MFE` + `zen_mode` 价格脱敏）及纯逻辑 Vitest 单测
- [ ] 3.2 在复盘日志 `DayView`（支持多品种/多笔点击聚焦联动与回填后实时刷新指标）以及单笔详情 `TradeDrawer` / `TradeDetailPanel` 集成 K 线回放，构建更新内嵌前端产物

## 4. Full-Stack E2E, Independent HardReview & Live 8791 Rollout
- [ ] 4.1 新增 `frontend/e2e/kline-replay-maemfe.spec.ts` 全栈 E2E（覆盖公开拉取、CSV 导入防覆盖、图表回放、`MAE/MFE` 自动回填、隐私脱敏与备份包不含 `klines.db`），跑通 `./scripts/verify.sh` 与 `./scripts/verify-e2e.sh`，完成 `HardReview · GPT-6 Astra` 独立审查并闭环全部 P0/P1
- [ ] 4.2 核验 GitHub `v0.1.2` 签名产物发布成功，热更新 `127.0.0.1:8791` 服务（保留 191 笔交易与全部本地个人数据），实测拉取真实行情回放截图并同步代码至 GitHub `main`
