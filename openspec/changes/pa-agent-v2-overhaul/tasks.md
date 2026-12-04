# Tasks

## 1. Group 1: Contracts and OpenSpec Gate

- [x] 1.1 Extend `internal/contracts/types_paagent.go` and `frontend/src/contracts/api.ts` with multi-timeframe `HTFContext`, data freshness fields, `bypass_gate`, `POST /agent/runs/{id}/stage2`, and follow-up refresh metadata, then run `go generate ./internal/contracts`

## 2. Group 2: Backend Marketdata & PA Agent Engine Overhaul

- [x] 2.1 Upgrade `internal/marketdata/{engine.go,provider.go,snapshot.go}` to merge sub-bucket Yahoo quotes, clean legacy misaligned public bars on startup, and persist `kline_series_meta` feed observation timestamps and delay seconds, verified by `go test -race ./internal/marketdata/...`
- [x] 2.2 Refactor `internal/paagent/{features.go,prompts.go,validator.go,incremental.go,orchestrator.go,chat.go,store.go,routes.go}` for `as_of`-bounded HTF summaries, compact pipe-table prompts (~80% smaller), 2-decimal RR & `K#` normalization, enriched wait cards, `POST /runs/{id}/stage2` force-Stage-2 execution, workbook-scoped lineage, and full-context delta chat, verified by `go test -race ./internal/paagent/...`

## 3. Group 3: Trader-First Workbench UI & Bidirectional Chart Linking

- [x] 3.1 Refactor `frontend/src/features/agent/*`, `klineReplayModel.ts`, and `entry` handoff into the 5-view unified cockpit (no raw JSON wall, inline executive card + force-Stage-2 trigger + quick chat with live-refresh toggle, Stage-1 structure & bar-by-bar view, unified list/canvas tree tab, auto-restore latest run, decoupled close-wait scope, always-visible CSV import, S1/S2 & R1/R2 lines, `K#` click-to-zoom chart focus, and full `marketCycle`/`alwaysIn`/`entryOrder` prefill), verified by `npm --prefix frontend run typecheck` and `npm --prefix frontend run test`

## 4. Group 4: E2E Regression, Independent HardReview, and Live 8791 Rollout

- [x] 4.1 Update `frontend/e2e/helpers/mock-ai.ts` and `frontend/e2e/pa-agent-and-close-outcome.spec.ts` for the v2 prompt format, force-Stage-2 flow, K-bar chart focus, HTF resonance, and unified workbench, and pass `./scripts/verify.sh` + `./scripts/verify-e2e.sh`
- [ ] 4.2 Run fresh `HardReview · GPT-6 Astra` independent review, resolve any P0/P1 findings, rebuild & restart `portfolio-web.service` on `127.0.0.1:8791`, and verify live clean `ES/MES` cache & workbench
