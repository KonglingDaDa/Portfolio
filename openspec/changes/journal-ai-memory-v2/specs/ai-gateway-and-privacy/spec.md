# AI Gateway and Privacy Specification

## ADDED Requirements

### Requirement: Reasoning Model Compatibility and Multi-Key Encryption
系统 SHALL 兼容 DeepSeek 推理模型（如 `deepseek-v4-pro`、`deepseek-reasoner`）及主流 OpenAI 兼容模型，支持思考链与正文分离解析、充足默认输出预算与版本化多密钥加密存储。

#### Scenario: DeepSeek 推理模型连通性测试与整日诊断不因思考链截断失败
- **WHEN** 用户配置返回 `reasoning_content` 的推理模型执行连通性测试或日复盘诊断
- **THEN** 连通性测试 MUST 提供至少 `512` tokens 预算，日诊断单次请求默认预算 MUST 不少于 `4096` tokens（默认 `8192`）且网关超时不少于 `90s`；仅将 `message.content` 作为 JSON 正文解析（剥离平衡外围 Markdown 代码块围栏），严禁把 `reasoning_content` 混入保存内容，并对 `length` 截断与 `content_filter` 返回区分明确的错误信息

#### Scenario: 多用途 API Key 独立加密且便携备份自动剥离全部密钥
- **WHEN** 用户分别配置主模型、TypeSafe Jev、Embedding 或受控搜索 API Key 并导出整包备份 ZIP
- **THEN** 服务端 MUST 使用绑定用途与规范化端点的版本化 AEAD AAD 加密存储（平滑兼容旧版 `ai_config` 密文读取），且导出的备份账本中 MUST 剥离全部明文与密文密钥字段

### Requirement: Zen Mode End-to-End Privacy and Numeric Verification
系统 SHALL 在隐私模式（`zen_mode`）下阻断向外部 AI 发送任何绝对美元金额、成交价格与手数，并对 AI 文本中的金融数字执行证据核验与前端同步打码。

#### Scenario: 开启隐私模式执行 AI 诊断时外发请求零金额泄露
- **WHEN** `app_settings` 中 `zen_mode` 为 `true` 且用户触发任意 AI 诊断或体检接口
- **THEN** 后端发往上游模型的 HTTP 请求体 MUST 剥离 `net_pnl`、`gross_pnl`、`avg_entry_price`、`avg_exit_price`、`total_qty`、美元红线阈值及未脱敏自由金额文本，仅发送 R 倍数、胜率与百分比指标，并在响应标记 `zen_redacted=true`

#### Scenario: 切换隐私模式时 AI 生成正文中的金额同步打码
- **WHEN** 页面展示含 `⟦$:...⟧` 或美元金额文本的 AI 诊断结果且用户开启 `zen_mode`
- **THEN** 前端 MUST 将 AI 正文中的全部美元金额打码隐藏（仅保留 R 倍数与百分比），关闭 `zen_mode` 后恢复显示
