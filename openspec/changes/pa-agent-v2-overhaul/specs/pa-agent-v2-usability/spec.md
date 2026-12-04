# Spec Delta

## Purpose

本规格定义盘面 Agent v2 的行情防污染与延迟校准、多周期配套摘要、紧凑定量提示词、强制阶段二补跑、全景追问与一屏双向定位工作台。

## ADDED Requirements

### Requirement: Sub-Bucket Quote Normalization, Startup Self-Heal, and Feed Clock Finality
行情引擎 MUST 归并日内同一周期桶内的尾部瞬时报价，并在启动时自动清理历史非整桶公开伪棒。盘面引擎 MUST 按上游观测时间 `feed_as_of` 判定未收盘棒与延迟状态，禁止仅凭本机墙上时钟将延迟源未走完桶晋级为 `K1`。

#### Scenario: 公开延迟行情剔除尾部伪棒并准确识别未收盘棒
- **WHEN** 上游公开行情返回同一五分钟桶内的开盘棒与尾部秒级报价且存在十分钟延迟
- **THEN** 系统归并同桶数据并按上游观测时钟将未走完桶标为未收盘棒，界面显示延迟提示且 `K1` 保持真实已收盘棒。

#### Scenario: 等待收盘期间翻阅历史记录不串台
- **WHEN** 用户对品种 A 启动等待收盘，等待期间在历史页点击查看品种 B 的旧记录
- **THEN** 到点收盘后仍按启动时冻结的品种 A 参数提交分析，不误跑品种 B。

### Requirement: As-Of Bounded Multi-Timeframe Context, Compact Prompts, and Force Stage-2
后端 MUST 按主周期自动构建截止于主周期收盘时刻的高周期结构摘要（`HTFContext`），并使用紧凑定量表与两位小数比率组装提示词。阶段一仅在结构不可读时返回 `wait`；短路记录 MUST 挂载本地知识与案例、保留观察要点，并支持通过 `POST /api/v1/agent/runs/{id}/stage2` 在原快照上补跑阶段二。

#### Scenario: 多周期配套摘要防穿越注入与短路后强制补跑阶段二
- **WHEN** 用户在 `5m` 周期运行分析且阶段一返回 `wait` 短路，随后点击「强制深入阶段二推演」
- **THEN** 系统携带严格截止于主周期收盘时刻的 `1h` 与 `1d` 结构摘要直接在原快照上补跑阶段二，流式返回完整策略结论。

### Requirement: Unified Five-View Trader Workbench, Delta Chat, and K-Bar Chart Focus
右侧工作台 SHALL 提供「推演与对话」「结构与预测」「二元决策树」「历史与回放」「上下文与调试」五个视图。首屏 MUST 隐藏裸 JSON 刷屏并内嵌核心决策卡与带刷新对比开关的追问栏。点击任意 `K#` 棒号或决策树节点 SHALL 联动缩放高亮左侧 K 线图，带入「交易录入」SHALL 同步预填市场周期、总是方向与挂单类型。

#### Scenario: 点击棒号胶囊或决策树节点联动定位左侧 K 线图
- **WHEN** 用户在推演卡片、逐棒摘要或二元决策树中点击 `K1-K5` 依据
- **THEN** 左侧 K 线画布平滑聚焦至 `K1` 到 `K5` 区间并高亮对应棒位。

#### Scenario: 勾选附带最新盘面变化发起连续追问
- **WHEN** 分析完成后新收盘多根 K 线，用户勾选「附带最新盘面变化」发送追问
- **THEN** 后端注入原分析证据与新增 K 线及关键位触碰变化，流式返回并标注基于最新快照核验。
