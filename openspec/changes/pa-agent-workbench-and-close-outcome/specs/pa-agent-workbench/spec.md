# Spec Delta

## Purpose

本规格定义侧边栏独立的「盘面 Agent」读图工作台。系统结合确定性 K 线几何预计算、两阶段流式推理与本地交易系统挂载。工作台提供等待收盘、增量分析、挂单画线、决策树推演与历史回放能力。

## ADDED Requirements

### Requirement: Standalone Chart Agent Workbench and Wait-for-Close Controls
系统 SHALL 在日内侧边栏提供 `盘面 Agent`（`#agent`）工作台。顶栏支持切换数据源、品种、周期、K 线根数、决策倾向、收盘倒计时与持续跟踪。页面每次加载 MUST 默认关闭持续跟踪。

#### Scenario: 勾选等待当前 K 线收盘后倒计时归零自动提交
- **WHEN** 用户选定 `MES` `5m` 且最新 K 线未收盘，勾选「等待收盘」后点提交
- **THEN** 顶栏展示剩余收盘秒数倒计时。当前棒收盘并拉取新棒后自动启动分析。

#### Scenario: 左侧 K 线快照画线、奇数棒号与一键带入手工录单
- **WHEN** 分析产出有效挂单建议（方向、入场、止损、`TP1`、`TP2`）与支撑阻力位
- **THEN** 图表展示 `EMA20`、奇数棒号与挂单及支撑阻力虚线。点击「带入交易录入」即跳转预填表单，不自动入库。

### Requirement: Deterministic Geometry, Two-Stage Streaming, and Incremental Delta
后端 MUST 对不少于 20 根已收盘棒计算几何与结构特征，并按两阶段异步流式执行。阶段一判定等待时 MUST 本地短路跳过阶段二调用。同品种同周期新增 `1..10` 根已收盘棒且锚点对齐时 SHALL 支持坐标平移增量分析。

#### Scenario: 阶段一前置闸门判定等待时本地短路并延续有效画线
- **WHEN** 阶段一返回 `gate_result = "wait"`，且上轮同品种周期挂单未被最新价击穿
- **THEN** 后端跳过阶段二模型调用并直接返回观望结果。图表保留上轮挂单线并标注「延续」。

#### Scenario: 新增收盘 K 线满足锚点对齐时执行增量分析
- **WHEN** 同品种同周期已有成功记录，随后新收盘 3 根棒且上轮 `K1` 仍在窗口内
- **THEN** 顶栏提示可执行「增量分析（+3 根）」。后端把旧棒号加 3 并输出含 `incremental_delta` 的结果。

#### Scenario: 已收盘 K 线不足 20 根时前置拦截
- **WHEN** 当前选定品种与周期的已收盘 K 线少于 20 根，用户点击提交分析
- **THEN** 接口立即返回数据不足提示，不调用外部大模型接口。

### Requirement: Right-Pane Multi-Tab Views, Binary Tree Animation, Chat, and Replay
右侧工作台 SHALL 提供实时对话、决策卡片与决策树列表页。同时 SHALL 提供分支动画、历史回放与原始调试页。记录存入 `state/pa_agent.db`。多轮追问 MUST 注入程序计算的 `K1` 客观锚点。逐帧回放期间 MUST 锁定追问输入。

#### Scenario: 查看二元决策树列表与分支动画推演联动
- **WHEN** 两阶段分析完成后，用户打开「二元决策树」与「分支动画推演」标签页
- **THEN** 列表页展示逐步判定与折叠节点。动画页渲染左右二元分叉、虚线对照支、粒子流与终点脉冲，支持播放与重播。

#### Scenario: 基于已完成分析发起多轮追问与历史逐帧回放
- **WHEN** 用户在对话页发送追问，随后在历史回放页对已存运行记录点击「逐帧回放」
- **THEN** 追问流式返回并写入已存运行记录。逐帧回放重现流式文本、画线与决策树动画，同时禁用追问输入框。

### Requirement: Generic Empty-Default Source and Privacy Redaction
全部源码、提示词与默认配置 MUST 保持通用脱敏与流派中立。空白账本按中性结构规则运行。已配置账本自动挂载本地 `TradingPlaybook`、知识库与历史案例。开启 `zen_mode` 时 MUST 隐藏所有价格刻度、价位与金额。

#### Scenario: 空白默认账本与本地交易系统双态运行及隐私脱敏
- **WHEN** 在空白账本或已配个人系统的账本运行分析，随后开启 `zen_mode`
- **THEN** 空白账本正常产出中性分析，已配账本在调试页列出命中来源。开启 `zen_mode` 后图表改百分比轴且价位显示 `••••`。
