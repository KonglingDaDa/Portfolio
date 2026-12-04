# Portfolio — Investment & Trading（美股 & 期货本地交易复盘管理平台）

> 常驻意图：`docs/INTENT.md` ｜ 需求与架构：`docs/REQUIREMENTS.md`、`docs/ARCH_AND_BENCHMARKS.md` ｜ 视觉参考：`docs/REFERENCE_SCREENSHOTS.md`
> 规格与任务真源：`openspec/changes/`（`portfolio-v1-platform`、`dashboard-design-polish`、`journal-ai-memory-v2`、`github-self-updater`、`release-testing-guardrails`）

## 开发命令（快车道）

```bash
# dev（一键启动 Go 后端 127.0.0.1:8791 + 前端 Vite 热更新 127.0.0.1:5174，严格只绑 127.0.0.1）
make dev
# 单独跑后端或前端：
go run ./cmd/portfolio --addr "127.0.0.1:${PASEO_PORT:-8791}"
cd frontend && npm run dev -- --host 127.0.0.1 --port "${PASEO_PORT:-5174}"

# test（后端单测 + Rapid 属性测试 + v0.1.0 冻结库兼容 + Vitest 前端单测）
go test -race ./...
npm --prefix frontend run test
# 模块化 Playwright 全栈浏览器回归（8 个 spec 文件，独立回环端口与临时 SQLite）
./scripts/verify-e2e.sh

# check（全量门禁：gofmt + Go/TS 契约校验 + Vitest + go vet + 单测 + 三端交叉编译 + 原生冒烟）
./scripts/verify.sh

# 契约重生成与一键签名发版
go generate ./internal/contracts
./scripts/publish-github.sh v0.2.0
```

已知限制：本地服务只监听 `127.0.0.1`，美东远程访问地址统一写 `http://127.0.0.3:8791`。现网由 `systemctl --user status portfolio-web.service` 经 `portfolio-web-supervisor.sh` 常驻托管，兼容自更新热交接。远端公开仓 `KonglingDaDa/Portfolio` 使用 Git SHA-256 格式，本地工作区为 SHA-1。禁止直接运行裸 `git push`，统一运行 `./scripts/publish-github.sh [vX.Y.Z]` 桥接同步并触发 GitHub Actions 签名发版。

## 架构、板块与核心不变量

- **技术栈**：`Go 1.24+`（`CGO_ENABLED=0`、`net/http`、`go:embed` 单文件内嵌前端）+ 纯 Go `modernc.org/sqlite`（WAL + `STRICT` 表 + 外键）+ `shopspring/decimal` 定点数核算 + `React 19 / TypeScript / Vite 7 / Tailwind CSS 4`（`lightweight-charts 5` + `ECharts 6` + `TanStack Table 8`）。
- **界面品牌与三级导航**：
  - 顶部主标题为 **`Portfolio`**，副标题为 **`Investment & Trading`**。保留原版 `#e6e3f1`（亮色）与 `#090c11`（深色）双主题及 `.hero-scope` 黑曜石图表卡，禁止采用右侧抽拉展开页。
  1. **日内交易板块（置顶核心）**：包含 `统计总览`、`盘面 Agent`、`交易录入`、`复盘日志`、`深度分析`、`交易历史` 6 页。`统计总览` 提供双线净值对比、`F` 犯规日联动、季度对账条、近 100 单盈亏比与区间归因双切卡。`盘面 Agent` 提供两阶段流式分析、挂单画线、决策树推演与连续追问。派生库 `state/pa_agent.db` 不入备份包。`交易录入` 采用左右平分绿多红空切换、五档平仓结果与入场纪律自检。`复盘日志` 支持多工作表 Sheets、贴图笔记与 6 章节按日复盘，并支持内嵌 AI 观察窗、并行诊断与导出。
  2. **股票投资板块（可在设置显隐）**：包含 `股票总览`、`持仓明细`、`收益分析`、`交易数据` 4 页。
  3. **底部固定入口**：`设置与数据中心` 含 `品种规格`、`股票组合`、`纪律红线`、`形态卡片库`、`知识库与长期记忆`、`AI 与界面偏好`、`备份与迁移`、`软件更新` 8 个标签页，侧边栏附更新状态徽章。
- **金融核算与时间戳单真源**：
  - `GC/MGC`、`NQ/MNQ`、`ES/MES` 及自定义期货/美股品种的乘数、Tick Size 与双边费率统一由 SQLite `instruments` 表驱动。交易入库快照保存 `multiplier_snapshot`，严禁前端硬编码乘数或用浮点数算钱。
  - 分批加减仓（`EXECUTIONS`）的初始 `1R` 分母锁定在 Flat-to-Flat 首笔开仓腿（`firstEntryPrice × firstOpenQty × multiplier`），后续加减仓不放大 `1R`。`QUICK` 模式显式传 `net_pnl` 时优先于价格推导。已平仓单支持五档 `close_outcome`：止盈/推盈计胜，止损/推损计负，推保不计胜率分母且不断连胜连亏。
  - 编辑历史记录未触碰时间控件时，原样回传原始 `RFC3339` 时间戳与 `trading_day`。这能防止截断亚秒或跨夏令时折叠改变 FIFO 批次顺序。
- **AI 异步诊断、长期记忆与隐私保护**：
  - `internal/ai` 按不可变任务代数（`*diagnosisJob` generation）隔离并发重跑与 SSE 订阅。后端支持 DeepSeek 与白名单联网搜索，并硬性校验模型引用的账本金额与 R 倍数。
  - 隐私模式（`zen_mode`）在前端卸载所有金额明文 DOM 与表单值。后端严格按 `DB writer -> taskPrivacy` 锁序执行任务级单向锁存，诊断期间开启过一次即全程脱敏落库。
  - `internal/memory` 维护混合检索知识库，确认按日复盘后经 Jev 门禁沉淀长期记忆。
- **Ed25519 签名自更新与防变砖交接（`internal/updater`、`cmd/portfolio-release`）**：
  - 默认连接公开仓 `https://github.com/KonglingDaDa/Portfolio` 静态下载通道，免 Token 且零 API 限额。私有调试 Token 独立存 `state/.update-token`（权限 `0600`），绝不写入 `ledger.db` 或备份包。导入备份时强制重置 `auto_apply_idle=false`。
  - 更新前置阶段先通过 Ed25519 验签再解析 `latest.json`，流式校验 SHA-256 并防御 Zip-Slip/Bomb。随后候选程序跑 `--self-check` 自检，拦截活跃 AI 与写请求（返 `409`），并用 `VACUUM INTO` 存近 5 份微备份。
  - 进程交接阶段复制当前健康的 `TargetExec` 作独立 `--update-worker` 看门狗，8 秒内轮询 `/health` 校验新版本与 `instance_id`。若启动失败，看门狗以 `mode=ro` 恢复账本快照并隔离脏 `-wal/-shm`。它先写 `ROLLED_BACK`，再最多 5 次退避拉起 `.prev` 旧版。

## 协作分工与红线

- **模型分工约定**：方案与思路设计用 `Gemini 4`。前端 UI 改动与精修必须派 `Frontend · Opus 5.5`。后端核心与纯开发任务交 `GPT-6 Astra` 或 `Backend · GPT-6.2 Sol`。高风险改动与合入终审统一派全新会话 `HardReview · GPT-6 Astra` 独立审查。
- **安全与边界红线**：
  - 服务只绑 `127.0.0.1`（允许 `Host: 127.0.0.1 / 127.0.0.3 / localhost`）。给用户的面板访问地址统一写 `127.0.0.3:<端口>`。
  - 物理不接实盘自动下单与券商交易密码。不常驻跑后台高频 Tick 推送。
  - 发版签名私钥（`~/.config/portfolio-release-signing.key`）、API Key、`.update-token`、原始交割单与本地账本目录（`.env` / `state/` / `data/`）严禁入仓。
  - 跨模块协作只认 `internal/contracts` 与 `frontend/src/contracts`（改 Go DTO 后跑 `go generate ./internal/contracts`）。禁止手改生成文件、禁止静默吞错或写静默回退兜底。
