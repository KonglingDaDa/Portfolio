# Journal AI and Review UX Specification

## ADDED Requirements

### Requirement: Balanced Day Overview and Complete 6-Chapter Review Structure
复盘日志（`#journal`）SHALL 消除 `01 当天总览` 左栏留白与重复火花柱，补齐单笔「交易心得 + 经验总结」双卡、结构化得失卡与带跳笔返回胶囊的反思锚点卡。

#### Scenario: 01 当天总览左右高度均衡且无重复迷你柱
- **WHEN** 用户打开任一交易日的 `#journal` 单日复盘视图
- **THEN** 逐笔净收益迷你柱 MUST 仅在顶栏统计条渲染一次；`01 当天总览` 左栏采用阅读态弹性结构并在底部展示非重复定性速览胶囊，无风险日 `DANGER` 暗卡展示正向安全态，左右两栏底边对齐无大块空白

#### Scenario: 02 关键交易双卡复盘、高频折叠与 05 反思跳笔往返
- **WHEN** 用户在 `02 关键交易` 展开交易或点击 `05 复盘结论`「今天值得想一想的事」右侧的 `第 X 笔 →` 按钮
- **THEN** 展开区 MUST 并排展示共享 `<TradeReviewNotes />` 的「交易心得」与「经验总结」双卡（兼容历史 `notes_md`）及信号 K/入场方式/开盘类型指标；点击反思锚点后页面精准滚动定位至目标交易并浮现 `↩ 回到 05 复盘结论` 一键返回胶囊

### Requirement: Non-Destructive Parallel AI Drafting and Narrow Single-Trade Review PATCH
系统 SHALL 支持分章并行 AI 诊断、后端 `ai_runs` 持久化、紫色 `AI 草稿` 来源标记、手写内容保护及不触碰成交腿的单笔 `PATCH` 采纳。

#### Scenario: AI 诊断不覆盖已有手写内容且重复运行不堆叠重复项
- **WHEN** 用户已在某章节填入手动复盘文字后点击「AI 诊断本日」或连续点击两次诊断
- **THEN** 空字段直接填入并标记 `AI 草稿` 状态；已有手写内容的字段 MUST 保留原手写文本并展示可选替换/追加建议；执行评语按固定维度合并、得失与教训仅更新未手改的旧 AI 项，且刷新页面或切换日期后可从 `ai_runs` 恢复草稿

#### Scenario: 单笔复盘采纳走专用 PATCH 与乐观锁防并发覆盖
- **WHEN** 用户采纳单笔 AI 建议或在抽屉/快编修改复盘属性
- **THEN** 请求 MUST 走 `PATCH /api/v1/intraday/trades/{id}/review` 携带 `expected_revision`，数据库中的 `trade_executions`、`trade_attachments` 与 `<!-- entry-checklist -->` 保持原样不变；若版本号过期则返回 `409 Conflict`，保存成功后当日 `03/04` 等级分布与复发率立即刷新
