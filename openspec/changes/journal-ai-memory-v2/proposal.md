# Proposal: Journal AI 85%+ Automation, Pure-Go Hybrid Memory, Pluggable Jev, Controlled Financial Context & Adaptive Dossier UX

## Why

1. **DeepSeek 推理模型一键诊断阻断**：现网 `internal/ai/diagnose.go` 将 `max_tokens` 写死为 `1500`、超时写死为 `25s`，连通性测试仅给 `32` tokens。当用户配置 `deepseek-v4-pro` / `deepseek-reasoner` 等推理模型时，内部 `reasoning_content` 思考链直接耗尽 token 配额触发 `finish_reason="length"`，导致 `content` 为空并报 `AI completion was empty, refused or incomplete`。
2. **两处高频页面版式留白失衡**：
   - `#history`（交易历史）展开详情在 2K/带鱼屏下受外层 `128rem` 与内层 `.dz` `96rem` 左贴死双重限制，右侧出现大片不对称灰底空白；且若无脑改成等宽 3 栏又会导致 8 列成交表横向滚动及无图/裸单坍塌。
   - `#journal`（复盘日志）`01 当天总览` 左栏重复渲染了顶栏已有的逐笔净收益火花柱，且 `align-content: start` 与右栏三张自适应长高的暗色卡片高度失衡，左下角留下大片空洞。
3. **复盘日志核心生产力闭环缺失**：现网缺少参考原图中的单笔「交易心得 + 经验总结」双卡结构、`信号K质量 / 入场方式 / 开盘判断 / 外部参考一致` 字段、`05 复盘结论` 的结构化得失卡与「今天值得想一想的 N 件事（带跳笔与返回胶囊）」；AI 诊断尚未覆盖全板块 85%+ 初稿起草，且存在覆盖手写字、重复点击无限追加、全量 `PUT` 误删成交腿/附件、隐私模式（`zen_mode`）外发与展示漏金额等工程隐患。
4. **缺少跨时间维度的知识库、长期记忆、高速语义裁判与受控外部背景**：单日复盘若只看当天孤立交易，无法追踪近 20 日纪律滑坡与「前几天立下的规矩今天是否明知故犯」，也无法结合 Al Brooks 原书卡片与当日 FOMC/CPI 等宏观大事件给出深度归因。

## What Changes

按三阶段（Phase 1 → Phase 2 → Phase 3）一次性完整落地「单流水线、零多子代理套娃、100% 本地单文件 SQLite 承载」的全栈升级：

- **底座与安全契约（Schema v3 + 乐观锁 + 隐私双端闭环）**：
  - 采用纯增补 `STRICT` 表升级至 `SchemaVersion = 3`（`trade_review_meta`、`daily_review_meta`、`ai_runs`、`memory_entries`），完整支持 `v1 → v2 → v3` 与 `v2 → v3` 备份恢复校验；将权威账本表与可重建 `FTS5` 派生索引分离。
  - 新增专用 `PATCH /api/v1/intraday/trades/{id}/review` 与 `revision` 乐观并发控制，物理禁止 AI 采纳或局部复盘修改触碰 `trade_executions` 与 `trade_attachments`，并在服务端守护 `<!-- entry-checklist -->`。
  - 建立 `zen_mode` 双端隐私防线：开启隐私模式时外发请求剥离全部美元金额、价格与手数（仅传 R 倍数与百分比）；AI 正文引用金额统一走可核验数字标记并在前端自动打码。
- **AI 网关修复、Jev 决策层与按章并发非破坏审阅流**：
  - 自适应 `deepseek-v4-pro` / OpenAI 推理与常规模型协议（`max_tokens` / `max_completion_tokens`、连通性测试 `512` tokens、单章诊断 `8192` tokens、总超时 `120s`、剥离平衡围栏、隔离 `reasoning_content`）；升级 `.ai-key` AEAD AAD 至 `v2:<purpose>:<base_url>` 支持多用途密钥隔离与备份自动脱密。
  - 可插拔接入 TypeSafe **Jev (`jev-1.14.0`, `POST /v1/systemone`)**：承担标准词库闭合打标（`Choice`+`Noul`）、RAG 候选重排去噪与长期记忆写入门禁；未配置 Key 时自动走纯 Go RRF + 确定性规则，绝不形成单点阻断。
  - `#journal` 诊断拆分为并行章节请求并落库 `ai_runs`（切日期/刷新不丢、不锁死保存按钮），覆盖顶栏评级点评、`01 总览`（含盘面阶段）、`02 关键交易`（确定性选关键单起草「交易心得+经验总结」及标签建议）、`03 执行`（4 维度按键合并）、`05 复盘结论`（结构化得失、公式化铁律、自动匹配原书卡、2～3 条跳笔反思追问）；采用紫色 `AI 草稿` 轨实现空字段直填、有手写字非破坏提示与单块重写。
- **两处 UI 版式重构与阅读态精修**：
  - `#history` 展开页按内容自适应 Bento 网格（数据页专属放宽至 `156rem`，2 条腿普通单收进标尺卡底，多腿单成交表跨 2 栏零横滚，无图不留空灰框，三无裸单收成 `44px` 一键补全条）。
  - `#journal` `01 当天总览` 移除重复迷你柱，改为默认阅读态限高排版 + 左栏非重复定性速览胶囊；补齐高频日连续普通小 Scalp 折叠、双语阅读器 `My Review / External Review` 切换与反思跳转后的 `↩ 回到 05 复盘结论` 返回胶囊。
- **纯 Go 混合记忆知识库、受控金融搜索与全站 4 项跨页 AI 协同**：
  - 内置纯 Go 中文二元/词法预分词 `FTS5` + SQL 结构相似度（仅配 DeepSeek 零 Embedding 亦可 100% 运行）+ 可选 `BLOB float32` 余弦 `RRF(k=60)` 语义混合召回；结合 SQL 近 5 日总览、近 20 日执行/红线趋势与近期 `Trading Lessons` 再犯对账单。
  - 内置美股重磅宏观日历（FOMC/CPI/NFP/PCE/四巫日）+ 防 SSRF 独立客户端与 `America/New_York` 交易时段截止时间锁，支持公开参考页拉取、FRED/SEC EDGAR（股票域）及白名单搜索引擎（Exa/Tavily/Perplexity）。
  - 落地 `#entry` CSV 智能表头映射、`#history` 批量裸单 AI 补标、`#analytics` 五层归因漏水点体检与 `#stocks` 持仓计划盲区体检。

## Non-goals

- 绝不接入任何券商实盘自动下单接口或索取券商交易密码（严守 `docs/INTENT.md` 物理边界）。
- 绝不构建多子代理循环自治对话迷宫（坚持确定性三段式流水线 `Go 算账 → Jev 裁判 → 主 LLM 成稿`）。
- 绝不在缺乏 K 线图或参考文本证据时编造 `Bar 1–8` 等盘面细节（必须返回时段描述或 `insufficient_evidence`）。
- 绝不在用户未点击确认/保存前由 AI 自动篡改已落库的单笔成交金额、手续费或硬性红线评级结果。
- 绝不做算命式美股涨跌预测或个股买卖推荐（股票 AI 体检严格限定为仓位集中度、止损/目标计划缺口与纪律自检）。

## Capabilities

- `ai-gateway-and-privacy`：多模型推理网关兼容、AEAD v2 多密钥加密、`zen_mode` 双端脱敏投影与数字防幻觉核验。
- `journal-ai-and-review-ux`：复盘日志 `01/02/03/05` 全板块补完、阅读态排版、并行 AI 诊断、`ai_runs` 持久化、紫色 `AI 草稿` 非破坏合并与单笔 `PATCH` 乐观锁采纳。
- `history-adaptive-dossier`：交易历史超宽屏数据页宽度分级、内容驱动型 Bento 展开详情与裸单补全工作流。
- `memory-rag-and-jev`：`SchemaVersion = 3` 无损备份迁移、纯 Go 中文 `FTS5` + 可选向量 `RRF` 记忆与原书知识库、近 5/20 日趋势与立规矩对账、可插拔 TypeSafe Jev 决策适配器。
- `controlled-search-and-sitewide-ai`：内置宏观日历、防 SSRF + 美东时间锁外部参考与白名单搜索，以及 CSV 表头映射、批量裸单补标、归因漏水体检与股票风控盲区体检。
