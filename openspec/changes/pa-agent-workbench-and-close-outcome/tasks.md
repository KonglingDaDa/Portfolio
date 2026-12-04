# Tasks

## 0. Group 0: Contracts, Schema v4 Skeleton, and Gate Verification

- [x] 0.1 Define `CloseOutcome` enum, `ClassifyCloseOutcome` helper, `AnalyticsDimensionCloseOutcome`, and full `paagent` DTO contracts in `internal/contracts/{types_intraday.go,types_analytics.go,types_paagent.go}`, run `go generate ./internal/contracts`, and add client methods in `frontend/src/contracts/api.ts`
- [x] 0.2 Upgrade `internal/db/{schema.sql,db.go,db_test.go}` and `internal/settings/restore.go` to `SchemaVersion = 4` (`trade_close_outcomes` STRICT table) and verify `go test -race ./internal/db ./internal/settings` (including `v0.1.0` frozen backup compatibility) passes

## 1. Group 1: Close Outcome Persistence, Canonical Win-Rate Engine, and AI Gateway Export (Disjoint Backend A)

- [ ] 1.1 Wire `close_outcome` read/write/validation and `CLOSE_OUTCOME` drill filtering across `internal/intraday/` (`store.go, review.go, history.go, tradequery/drill.go`) and verify `go test -race ./internal/intraday/...` passes
- [ ] 1.2 Unify win/loss/breakeven, win-rate, streak, `CLOSE_OUTCOME` breakdown/matrix, and consecutive-loss red-line math across `internal/analytics/`, `internal/journal/metrics.go`, and `internal/aicoach/`, and verify unit + property tests pass for `TAKE_PROFIT / TRAIL_PROFIT / TRAIL_LOSS / STOP_LOSS / BREAKEVEN` (including fee-negative breakeven trades)
- [x] 1.3 Export reusable SSRF-safe streaming completion helper `StreamCompletion` (with reasoning/content deltas and Zen latch helpers) in `internal/ai/` and verify `go test -race ./internal/ai/...` passes

## 2. Group 2: Native Chart Agent Backend Engine (`internal/paagent` & `internal/marketdata` Helper, Disjoint Backend B)

- [ ] 2.1 Implement `internal/paagent/{store.go,features.go,incremental.go}` (`state/pa_agent.db` WAL store, forming-bar separation, bug-free `EMA20/ATR14` + per-bar geometry + window structure + Measured Move + `shiftKlineRefs` incremental delta) and verify deterministic geometry & incremental unit tests pass
- [ ] 2.2 Implement `internal/paagent/{prompts.go,validator.go,orchestrator.go,chat.go,routes.go}` (100% generic neutral two-stage prompts, dynamic local `TradingPlaybook` + `memory_entries` + closed-trade experience routing, Stage-1 `wait` short-circuit & overlay continuity, strict monotonic price validator, SSE streaming, `K1`-anchored multi-turn chat, and `zen_mode` redaction) and wire into `internal/server/router.go` with full race-enabled unit/HTTP tests

## 3. Group 3: Standalone Chart Agent Workbench UI & Close Outcome Pills (Disjoint Frontend)

- [ ] 3.1 Build shared 5-option `CloseOutcome` pill selector/badge and canonical `classifyCloseOutcome` helper across `frontend/src/components/trade/` and wire into `#entry` (including prefill receiver from `#agent`), `#journal` (`SheetView, KeyTrades, TradeDrawer`), `#history` (filter, `TradeDetailPanel, QuickEdit`), `#overview` (`LastRCard, AttributionPanel, QuantPulse`), and `#analytics`, verifying Vitest unit tests pass
- [ ] 3.2 Extend `frontend/src/components/charts/{klineReplayModel.ts,KlineReplayHost.tsx}` for odd closed-bar sequence markers (`#1, #3...`), forming-bar indicator, semantic `Entry/SL/TP1/TP2/Support/Resistance` dashed lines, and `zen_mode` price masking, verifying chart model tests pass
- [ ] 3.3 Implement standalone `#agent` (`盘面 Agent`) workbench in `frontend/src/features/agent/` and sidebar navigation in `AppLayout.tsx / App.tsx` (top control bar with modulo wait-for-close countdown & incremental trigger, 5-step flow bar, 5-card summary strip, streaming + chat tab, decision card + forecast tab, binary tree table + collapsible nodes tab, SVG/RAF binary flow animation tab, frame-by-frame demo replay tab, and raw/context debug tab) in both dark & `#e6e3f1` light themes, verifying `npm --prefix frontend run test` and `npm --prefix frontend run build` pass

## 4. Group 4: Full-Stack E2E, Independent HardReview, and Live Deployment

- [ ] 4.1 Add Playwright full-stack E2E suite `frontend/e2e/pa-agent-and-close-outcome.spec.ts` covering 5-option `平仓结果` win-rate/breakeven math + filtering + `#agent` two-stage streaming, overlay lines, binary tree animation, incremental analysis, follow-up chat, demo replay, and `zen_mode` redaction, and verify `./scripts/verify.sh` + `./scripts/verify-e2e.sh` pass
- [ ] 4.2 Run fresh `HardReview · GPT-6 Astra` audit, resolve all P0/P1/P2 findings, update `AGENTS.md` navigation notes if needed, rebuild and restart live `portfolio-web.service` on `127.0.0.1:8791`, and verify live browser behavior and zero personal-strategy leakage in Git

## Workflow follow-up

- Sync clean commits via `./scripts/publish-github.sh` when requested or ready.
