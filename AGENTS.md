# Portfolio — Investment & Trading（美股 & 期货本地交易复盘管理平台）

> 常驻意图：`docs/INTENT.md` ｜ 逐图视觉参考：`docs/REFERENCE_SCREENSHOTS.md` ｜ 活跃规格与任务单真源：`openspec/changes/portfolio-v1-platform/`

## 开发命令（快车道）

```bash
# dev（后端 Go 单体服务 & 前端 Vite 热更新，严格只绑 127.0.0.1）
go run ./cmd/portfolio --addr "127.0.0.1:${PASEO_PORT:-8791}"
cd frontend && npm run dev -- --host 127.0.0.1 --port "${PASEO_PORT:-5174}"

# test（后端单测 + 契约校验）
go test ./...

# check（一键全量门禁：Go 静态检查 + 单测 + 前端 TypeScript 类型检查与构建 + 格式检查）
./scripts/verify.sh
```

已知限制：本地服务仅监听 `127.0.0.1`（远程预览走 `127.0.0.3:<端口>`）；Windows `.exe` 与 macOS `.app` 通过 `Makefile` 交叉编译目标产出。

## 架构与模块边界

- **技术栈**：`Go 1.24+`（`net/http` + `go:embed`）+ 纯 Go `modernc.org/sqlite`（WAL + 外键）+ `shopspring/decimal` 定点数核算 + `React 19 / TypeScript / Vite / Tailwind CSS`（`lightweight-charts` + `ECharts` + `TanStack Table`）。
- **界面品牌与侧边栏分组**：
  - 顶部主标题 **`Portfolio`**，副标题 **`Investment & Trading`**；
  1. **日内交易板块（置顶核心）**：`统计总览`（含双线对比盈利曲线与近 100 单盈亏比图）、`交易录入`、`复盘日志`（支持多工作表 Sheets、贴图笔记、6 章节按日深度复盘、导出 Notion/Markdown）、`深度分析`、`交易历史`；
  2. **股票投资板块（支持在设置中显隐）**：`股票总览`、`持仓明细`、`收益分析`、`交易数据`；
  3. **底部固定入口**：`设置与数据中心`（品种表、纪律红线、标准形态/原书卡片库、通用 AI 配置、整包备份恢复）。
- **品种与金额单真源**：`GC/MGC`、`NQ/MNQ`、`ES/MES` 及自定义期货/美股品种的乘数、Tick Size 与手续费统一由 SQLite `instruments` 表驱动（交易入库快照保存 `multiplier_snapshot`），严禁前端硬编码合约乘数或用浮点数算钱。

## 红线

- 服务只绑 `127.0.0.1`；给用户的面板访问地址统一写 `127.0.0.3:<端口>`
- 物理不接实盘自动下单与券商交易密码；不常驻跑后台高频 Tick 推送
- API Key、原始交割单与本地账本（`.env` / `state/` / `data/`）严禁入仓
- 跨模块协作只认 `internal/contracts` 与 `frontend/src/contracts`，禁止静默吞错
