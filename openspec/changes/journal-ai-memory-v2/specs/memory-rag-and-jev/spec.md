# Memory, RAG and Jev Specification

## ADDED Requirements

### Requirement: Schema v3 Lossless Migration and Zero-Embedding-Dependency Hybrid Retrieval
系统 SHALL 在单个本地 SQLite 账本上实现兼容 `v1/v2` 备份恢复的 `SchemaVersion = 3` 存储、中文预分词 `FTS5` 词法检索、可选 `BLOB` 向量 `RRF` 混合召回与近 5/20 日 SQL 趋势对账。

#### Scenario: 旧版 v1/v2 备份恢复至 v3 成功且自动重建全文索引
- **WHEN** 用户将 `SchemaVersion = 1` 或 `2` 的历史备份 ZIP 导入恢复至 `SchemaVersion = 3` 实例
- **THEN** 系统 MUST 按顺序完成升级并通过严格 Schema 校验，不因 `FTS5` 派生索引报错，恢复完成后立即可通过中文双字词（如「反手」「加仓」）检索到对应复盘与原书卡片

#### Scenario: 仅配置 DeepSeek 无 Embedding 接口时历史趋势对账与相似召回完整可用
- **WHEN** 用户仅配置聊天/推理模型（未配置 Embedding Key）执行日诊断或知识库搜索
- **THEN** 系统 MUST 通过 SQL 精确注入近 5 日总览、近 20 日执行/红线趋势及近期 `Trading Lessons` 再犯对账单，并通过中文预分词 `FTS5` + 结构化相似度召回相似历史关键交易与原书卡片，显式标注当前为词法+结构召回模式

### Requirement: Pluggable TypeSafe Jev System One Decision Layer
系统 SHALL 提供独立的 TypeSafe Jev（`POST /v1/systemone`）可选适配器，用于标准词库闭合打标、检索重排防注入与长期记忆入库门禁。

#### Scenario: 启用与未启用 Jev 时的确定性行为与降级语义
- **WHEN** 用户配置启用 Jev 执行标签建议或 RAG 重排，或未配置 Jev / 上游返回错误
- **THEN** 启用成功时通过单次并发 `Choice` / `Noul` 请求完成闭合枚举映射与无关/注入片段过滤；未配置时自动走本地规则与 RRF 排序；已配置但调用失败时返回明确降级提示而不静默吞错
