# Why

当前日内 AI 复盘与审阅缺少用户自由定义的交易系统入口。平台存在三个通用能力缺口：
1. **缺少空白起步的自定义交易系统设置**：每位交易者的流派与规则各不相同。首次打开设置应完全空白，由用户自由填写核心逻辑与标签。不应预置个人策略或拆分僵化槽位。
2. **大体积文档与识图缺口**：知识库目前仅支持小型 Markdown，无法直接脱图导入百兆级 `.docx` 书稿。卡片库也缺少粘贴截图的识图拆卡能力。
3. **复盘后缺少多轮追问**：单日诊断生成后，页面不支持连续对话。用户无法锚定当日证据与交易系统继续追问。

## What Changes

1. **通用自定义交易系统配置（`GET/PUT /api/v1/settings/trading-playbook`）**：
   - 新账本默认全部字段为空。源码与接口不含预设策略文本、流派枚举或特定家规硬编码。
   - 界面提供自由排版的「核心交易逻辑」与「复盘关注点与 AI 点评要求」两个文本区。同时支持选填系统名称、看盘平台、关注品种与自定义标签池。
   - 启用且内容非空时，配置自动注入日内诊断、复盘追问、单笔起草、批量起草与统计体检。美股长线体检物理隔离不受影响。隐私模式下自动脱敏文本中的金额与裸数字。
2. **纯 Go 流式脱图 `.docx` 导入与多模态识图拆卡**：
   - 新增 `POST /api/v1/memory/import-docx` 接口。后端流式解析正文与受界表格并跳过 `word/media/*` 大图，将 Markdown 切片幂等写入知识库。
   - 扩展 `POST /api/v1/ai/extract-pattern-card` 支持可选 `attachment_id`。视觉模型提取图片要点并挂载缩略图，隐私模式下前后端双重拦截外发图片。
3. **复盘日志内嵌多轮自由追问（`GET/POST/DELETE /api/v1/ai/day-chat`）**：
   - 复用 `SchemaVersion = 3` 的 `ai_runs`（`scope = 'DAY_CHAT'`）隔离保存普通与隐私会话，双向兼容旧版备份。
   - 在复盘日视图 `05 复盘结论` 与 `06 随手记` 之间内嵌追问卡片。支持通用快捷追问、实时检索知识库标题、折叠思考摘要与剥离历史思考链。

## Impact

- **Owned Paths**：`internal/contracts/`、`internal/settings/`、`internal/memory/`、`internal/ai/`、`frontend/src/contracts/`、`frontend/src/features/settings/`、`frontend/src/features/journal/`、`frontend/src/features/entry/`、`frontend/e2e/`。
- **Schema Compatibility**：保持 `SchemaVersion = 3` 不变，完全兼容 `v0.1.0` 与 `v0.1.1` 账本及备份恢复。
