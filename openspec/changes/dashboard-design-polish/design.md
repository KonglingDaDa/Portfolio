# Design

## Context

详见 `proposal.md`。当前仓库采用 `Go 1.24 + modernc.org/sqlite + shopspring/decimal` 后端与 `React 19 + TypeScript + Vite + CSS Custom Properties` 前端，样式按特性模块（`shell.css`、`statistics.css`、`analytics.css`、`history.css`、`entry.css`、`journal.css`、`stocks.css`、`settings.css`）物理隔离，非常适合在先冻结契约与共享零依赖 UI 原语后，通过多个独立 Git Worktree 并发无冲突推进。

## Goals / Non-Goals

**Goals:**
- 以零合并冲突的文件独占切分（File-Disjoint Workstreams），支持多路 `GPT-6 Astra` 子代理在独立 Worktree 最大并发落地全部审查修复项。
- 100% 保持 Mineral Dusk-Iris / Carbon Terminal 主题色彩体系、WCAG AA 对比度（≥4.5:1）、`zen_mode` 隐私脱敏严密性及既有 38 项档案/6 章节复盘完整度。
- 通过确定性 Go 单元测试与扩充版 Playwright 真实浏览器回归套件（覆盖 `3440 / 1440 / 375` 视口与口径对账）锁死修复成果。

**Non-Goals:**
- 不引入任何重型第三方 UI 组件库（如 Radix/MUI/AntD），弹出日历与深色浮层均使用原生 HTML Popover / 定位与受控状态轻量实现，保持构建体积与桌面低资源占用。
- 不修改 SQLite 表结构（Schema 保持 v2，所有补齐统计均由现有账本流水与工作表元数据实时定点数精算得出）。

## Decisions

1. **前置冻结契约与共享 UI 原语（Group 0 基线先行）**：
   - **选择**：在派生并发 Worktree 之前，先在主干完成两处向后兼容 DTO 扩展（`HistoryFilter.StatsOnly` + `HistoryResult.HistorySummary`；`HoldingPosition.TaxWithheld` + `StockContribution.TaxWithheld`，运行 `go generate ./...` 同步 TypeScript 类型）以及三个独立零耦合共享组件（`frontend/src/components/ui/InfoTip.tsx`、`DatePopover.tsx`、`nyseHoliday.ts`）。
   - **理由**：若让并发子代理各自造 Tooltip/日历或同时改 `contracts/` 与 `styles.css`，必引发类型缺失或合并冲突；前置落盘后 6 个并发工作流从第 0 秒即可直接调用统一组件并独立跑通 `tsc --noEmit`。
   - **备选方案**：事后统一抽公共组件——会导致返工和二次合并冲突，弃用。

2. **6 路严格物理隔离的并发工作流（Wave 1 Disjoint Partition）**：
   - **W1（全局壳层 + 全局样式 + 设置中心）**：独占 `frontend/src/components/layout/**`、`frontend/src/styles.css`、`frontend/src/features/settings/**`。
   - **W2（Go 后端口径与月度未开盘修复）**：独占 `internal/intraday/**`、`internal/stocks/**`、`internal/analytics/**`。
   - **W3（日内统计总览 + 深度分析前端）**：独占 `frontend/src/features/statistics/**`、`frontend/src/features/analytics/**`。
   - **W4（交易历史 + 交易录入 + 复盘日志前端）**：独占 `frontend/src/features/history/**`、`frontend/src/features/entry/**`、`frontend/src/features/journal/**`。
   - **W5（股票总览 + 持仓明细 + 股票公共库与样式）**：独占 `frontend/src/features/stocks/{OverviewPage.tsx,HoldingsPage.tsx,HoldingDossier.tsx,StockCommandBar.tsx,StockSparkline.tsx,StockPriceRuler.tsx,index.tsx,ui.tsx,stocks.css,lib/**}`。
   - **W6（股票收益分析 + 交易流水 + 图表宿主）**：独占 `frontend/src/features/stocks/{PerformancePage.tsx,ActivitiesPage.tsx,ActivityEditor.tsx,ImportWizard.tsx,useActivityDraft.ts,charts.tsx,TimeChartHost.tsx,StockTimeChart.tsx,EChartHost.tsx}`。
   - **理由**：任意两路工作流的可写文件集合交集严格为空集（`∅`），Git 合并时零文件重叠，最大化并发吞吐。

3. **日历浏览月份与全局统计区间解耦**：
   - **选择**：在 `#overview` 内为 `CalendarCard` 维护独立的浏览月份状态（默认若当月无已平仓交易且存在历史交易月，自动定位至最近有交易月份 `recentMonth`），仅在顶栏显式修改全局月份或从 URL 带入 `?date=` 时同步，避免用户点 `< / >` 翻看上月日历时意外篡改左侧「近 3 个月」收益曲线的截止锚点。

4. **持仓地图（Treemap）色彩降噪保留双视图**：
   - **选择**：保留用户熟悉的持仓地图矩形树图与类别占比条双切换，但去掉 `charts.tsx` 中放大微小波动的 `Math.sqrt` 映射，将 `±1%` 以内的日常窄幅震荡收敛为低饱和中性色阶，仅在显著异动（`≥2.5%~3%`）时拉升色彩对比，并在 `SignalsCard` 补齐单日 `>5%` 异动与低现金预警（带一键记入金动作）。

## Risks / Trade-offs

- **[Risk] 自定义弹出日历或深色浮层在视口边缘被裁切** → **Mitigation**：`InfoTip` 与 `DatePopover` 统一使用视口边界测量（`getBoundingClientRect` 夹逼至 `8px` 安全边距）并在 `375px` 窄屏自动居中/贴底展示，支持 `Escape`、滚动与外部点击关闭。
- **[Risk] 股票 `useLoader` 保留旧数据（Stale）后跨账户切换短暂显示旧账户残留** → **Mitigation**：仅在 `stale: true` 期间对内容区施加显式 `.pf-stale`（`opacity: 0.45; pointer-events: none`）视觉降噪，并在响应返回或报错时立即原子替换，旧请求通过 `AbortController` 严格取消防竞态。
- **[Risk] 6 路分支合并后跨模块交互细节遗漏** → **Mitigation**：Wave 2 专门补充端到端 Playwright 回归用例（`T09`），并在全新零历史上下文会话中派独立 `HardReview · GPT-6 Astra` 终审把关。

## Migration Plan

1. 纯本地单机无状态前端与只读查询计算逻辑升级，SQLite Schema 无变更，历史账本与备份包 100% 原地兼容。
2. 合入主干并通过 `./scripts/verify.sh` 与 `./scripts/verify-e2e.sh` 全绿后，重新编译 `./bin/portfolio` 并平滑热重启 `127.0.0.1:8791`。
