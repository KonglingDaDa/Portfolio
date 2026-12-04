## ADDED Requirements

### Requirement: Universal Empty-by-Default Custom Trading Playbook
系统 SHALL 在 `app_settings`（`key = 'trading_playbook'`）中持久化用户的自定义交易系统配置，并通过 `GET /api/v1/settings/trading-playbook` 与 `PUT /api/v1/settings/trading-playbook` 提供读写能力。全新账本默认返回空白配置（所有文本为空字符串、列表为空数组），不包含任何预设个人策略文本或固定流派枚举。当 `enabled = true` 且至少填写了一项非空内容时，系统 MUST 将该配置注入 `diagnose-day`、`day-chat`、`diagnose-trade`、`batch-suggest-trades` 与 `audit-analytics`，且 MUST NOT 注入 `audit-stocks`；在 `zen_mode` 下 MUST 对配置内的货币与裸数字执行脱敏。

#### Scenario: 新账本首次读取为空白并在保存后注入日内 AI 与脱敏保护
- **GIVEN** 全新初始化的账本且未保存过交易系统配置
- **WHEN** 前端调用 `GET /api/v1/settings/trading-playbook`，随后用户填写自由格式的 `core_logic`、`review_focus`、`primary_symbols` 与自定义标签并调用 `PUT /api/v1/settings/trading-playbook`，再分别于普通模式与 `zen_mode=true` 下触发日内 AI 接口及 `audit-stocks`
- **THEN** 首次读取 MUST 返回全部为空的字段；保存后日内 AI 请求系统提示词 MUST 包含 `<personal_trading_playbook>`（`audit-stocks` 不包含）；在 `zen_mode=true`（含重试前切换开启）下系统提示词中的货币与裸账户数值 MUST 被隐藏，而 `1:2`、`2%`、`1.5R`、`5m` 等无量纲技术记号正常保留。

### Requirement: Streaming Media-Skipping DOCX Import and Zen-Guarded Vision Card Extraction
系统 SHALL 提供 `POST /api/v1/memory/import-docx` 纯 Go 流式解析 `.docx` 正文与表格（跳过 `word/media/*` 图片资源，受大小、行列数与上下文取消保护）并幂等切块写入 `memory_entries`；同时 `POST /api/v1/ai/extract-pattern-card` SHALL 支持可选 `attachment_id` 多模态识图拆卡，并在 `zen_mode=true` 时拒绝外发图片。

#### Scenario: 流式导入含大图 .docx 与识图拆卡隐私拦截
- **GIVEN** 一份含 `word/media/*` 大图、多级标题与表格的 `.docx` 文件，以及一张已上传的形态截图附件
- **WHEN** 用户上传该 `.docx` 导入知识库，并分别在 `zen_mode=true` 与 `zen_mode=false` 下请求识图拆卡
- **THEN** `.docx` 正文与表格 MUST 按章节切块幂等入库且 `attachments/` 不落地文档内嵌图片；识图拆卡在 `zen_mode=true` 下 MUST 返回 `400` 且零上游请求，在 `zen_mode=false` 下 MUST 返回结构化卡片草稿并回填 `attachment_id`。

### Requirement: Inline Multi-Turn Day Free Chat with Privacy Thread Isolation
系统 SHALL 提供 `GET / POST / DELETE /api/v1/ai/day-chat` 接口并在复盘日志日视图内嵌（非右侧抽屉）多轮追问卡片，按 `(workbook_id, trading_day, zen_redacted)` 隔离存储于 `ai_runs`（`scope = 'DAY_CHAT'`），自动关联当日账本证据与实时知识库检索结果，并在多轮续聊时剥离历史思考摘要。

#### Scenario: 复盘日视图多轮追问、引用展示与切换隐私清空草稿
- **GIVEN** 某交易日存在成交记录与知识库条目
- **WHEN** 用户在复盘日视图内嵌追问卡连续发送两轮问题，随后在输入框填入未发送草稿并切换右上角隐私模式
- **THEN** 第二轮请求上游消息 MUST 携带首轮问答且不含首轮 `reasoning_summary`，前端渲染 Markdown 回答与引用书目徽章；切换隐私模式后未发送草稿 MUST 立即清空并切换至隔离的隐私对话线程。
