# Controlled Search and Sitewide AI Specification

## ADDED Requirements

### Requirement: Built-in Macro Calendar and SSRF-Safe Time-Locked Reference Fetch
系统 SHALL 内置美股核心宏观日历标记，并提供拒绝内网/回环 IP 且锁定 `America/New_York` 交易日截止时刻的受控外部参考拉取与白名单搜索。

#### Scenario: 宏观事件日自动标记且外部抓取阻断内网 SSRF 与未来时间穿越
- **WHEN** 复盘日期命中 FOMC/CPI/NFP 等宏观事件日，或用户请求拉取外部参考 URL / 执行白名单联网搜索
- **THEN** 页面自动展示当日宏观事件提示；外部客户端 MUST 拒绝访问 `127.0.0.1`、RFC1918 私网、链路本地地址与跨源凭据重定向，历史交易日检索上限严格锁死在该交易日美东收盘前，遇到 `401/403` 付费墙时返回清晰提示引导粘贴原文

### Requirement: Cross-Page High-Value AI Assistants
系统 SHALL 在不破坏账本确定性计算的前提下，于 `#entry`、`#history`、`#settings`、`#analytics` 与 `#stocks` 提供只读建议型 AI 辅助工具。

#### Scenario: CSV 表头映射、原书笔记拆卡、批量裸单补标与归因/持仓体检闭环
- **WHEN** 用户在 `#entry` 请求 CSV 智能表头映射、在 `#settings` 粘贴读书笔记拆解 `PatternCard`、在 `#history` 批量为裸单生成标签草稿，或在 `#analytics` / `#stocks` 运行漏水点与持仓纪律体检
- **THEN** 各接口 MUST 返回通过契约校验的结构化建议（仅在用户点击确认后写入对应单真源表），且在 `zen_mode` 开启时所有外发请求均经过金额脱敏
