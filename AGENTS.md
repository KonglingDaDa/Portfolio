# Portfolio — Investment & Trading（美股 & 期货日内复盘平台）

> 意图书：`docs/INTENT.md`（先读它再动手）。

## 开发命令（快车道）

```bash
# dev（后端 & 前端，选定栈落盘后启用；统一只绑 127.0.0.1）
.venv/bin/python -m uvicorn backend.app:app --host 127.0.0.1 --port "${PASEO_PORT:-8791}"
cd frontend && npm run dev -- --host 127.0.0.1 --port "${PASEO_PORT:-5174}"

# test
.venv/bin/python -m pytest tests/ -x -q

# check
PY=$([ -x .venv/bin/python ] && echo .venv/bin/python || echo python3); "$PY" -m compileall -q backend scripts 2>/dev/null; git diff --check
```

已知限制：仓刚建（2026-11-30），目前仅含意图书与工程骨架，应用代码待第一阶段落地。

## 架构与模块边界

- **界面品牌与两大侧边栏板块**：
  - 侧边栏顶部主标题 **`Portfolio`**，副标题小字 **`Investment & Trading`**；
  1. **日内交易板块（优先级最高）**：统计总览（核心）、交易录入、复盘日志（核心）、深度分析、交易历史；
  2. **股票投资板块**：股票总览、持仓明细、收益分析、交易数据。
- **品种配置单真源**：`GC`（黄金）、`NQ`（纳指）、`ES`（标普 500）及自定义期货/美股品种的乘数（multiplier）、Tick Size、点值与费率统一由数据库品种表驱动，禁止在前端或统计接口里写死合约乘数。
- **AI 与盘口分析**：AI 能力通过本地 Magpie 网关（`127.0.0.1:3425`）调用，输出必须走结构化校验与显式报错，禁止静默吞错。

## 红线

- 服务只绑 `127.0.0.1`；对外映射统一用 `127.0.0.3:<端口>`
- 不接实盘自动下单执行；本仓是记录、统计、复盘与分析平台
- API Key、原始对账单或导出凭据不进仓（`.env` / `state/` 已由 `.gitignore` 排除）
- 台账单真源在 `state/ledger.db`，开启 WAL 与外键约束
