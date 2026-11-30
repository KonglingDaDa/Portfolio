# Tasks

## 0. 骨架包 P0：跨平台工程底座、SQLite 迁移、共享契约与外壳（集成人）

- [x] 0.1 更新项目 `AGENTS.md`、`docs/INTENT.md`、`docs/REQUIREMENTS.md` 与 `paseo.json`，对齐已拍板的 Go + SQLite + React 双端方案与快车道验证命令
- [x] 0.2 初始化 Go 模块（`go.mod`：`modernc.org/sqlite`、`shopspring/decimal`）与 `internal/db`（开启 WAL 与外键、创建全部核心表迁移、预置 `GC/MGC/NQ/MNQ/ES/MES` 及常用美股、默认工作表与 6 条红线阈值种子数据），编写数据库初始化单测
- [x] 0.3 定义冻结 `internal/contracts` 与 `frontend/src/contracts` 全部 DTO 类型、统一错误响应与模块化路由注册接口（`internal/server` + `cmd/portfolio/main.go` 绑定 `127.0.0.1` + 静态 `embed` + Windows/macOS 跨平台 `Makefile` 构建目标）
- [x] 0.4 初始化 `frontend/`（React 19 + TypeScript + Vite + Tailwind CSS + `lightweight-charts` + `echarts` + `@tanstack/react-table` + `lucide-react`），实现全局壳层（`Portfolio / Investment & Trading` 侧栏日内交易置顶、顶栏工作表选择、`R / $` 切换、深浅色主题、专注模式、隐私模糊模式）与各功能页占位挂载点
- [x] 0.5 编写可执行一键验证脚本 `./scripts/verify.sh`（串联 `go vet ./...`、`go test ./...`、前端 `typecheck + build`、`git diff --check`）并在干净环境下全绿跑通

## 1. 工作包 P1：品种与红线设置、贴图附件仓、通用 AI 服务与整包备份（后端）

- **独占目录**：`internal/settings/**`、`internal/attachments/**`、`internal/ai/**`
- **不许碰**：`internal/contracts/**`、`internal/db/**`、`frontend/**` 及其他业务包目录
- **依赖**：P0
- **完成标准**：`./scripts/verify.sh` 全绿，且 `internal/settings`、`internal/attachments`、`internal/ai` 单测全绿
- **风险**：中（涉及 API Key 安全脱敏与备份归档完整性）
- [x] 1.1 实现 `internal/settings`：品种规格 CRUD（预设与自定义品种、根品种匹配函数）、6 项个人纪律红线配置读写、全局界面偏好读写、标准形态/原书战法卡片（`pattern_cards`）CRUD 及单测
- [x] 1.2 实现 `internal/attachments`：剪贴板图片上传（PNG/JPEG/WebP 校验、SHA256 去重落盘 `state/attachments/`）与安全流式读取接口及单测
- [x] 1.3 实现 `internal/ai`：通用 OpenAI 兼容 HTTP 客户端（支持本地网关与自定义 BaseURL/Key，密钥脱敏不回显），提供「外部英文复盘专业双语翻译（保留 PA 术语）」与「单日交易结构化诊断」接口及超时/未配置显式报错单测
- [x] 1.4 实现整包备份导出（SQLite 在线快照 + `attachments/` 打包 `.zip`）与备份包校验恢复接口及回环单测

## 2. 工作包 P2：日内交易账本、分批聚合、CSV 导入回滚与统计/深度分析引擎（后端）

- **独占目录**：`internal/intraday/**`、`internal/analytics/**`
- **不许碰**：`internal/contracts/**`、`internal/db/**`、`frontend/**` 及其他业务包目录
- **依赖**：P0
- **完成标准**：`./scripts/verify.sh` 全绿，且期货乘数定点数核算、Flat-to-Flat 聚合、CME 18:00 ET 切日、近 100 单 R 分布与 2D 交叉矩阵单测全绿
- **风险**：高（核心金融账目精度，禁止浮点误差）
- [x] 2.1 实现 `internal/intraday` 手工极速录单与编辑删除：支持单笔直录与分批加减仓明细腿聚合（Flat-to-Flat 与反手拆单）、品种乘数快照、止损自动算 `1R` 与手工直填 `R` 双模式、美东 18:00 期货交易日自动归属
- [x] 2.2 实现多格式 CSV 交割单导入与批次管理：自动剥离期货交割月后缀（如 `MESZ6 -> MES`）、支持 IBKR / TradingView / Tradovate / NinjaTrader 预设与自定义列映射、试算预览、`import_batches` 幂等写入与整批一键回滚
- [x] 2.3 实现 `internal/analytics` 统计总览引擎：支持按单工作表或合并全部实盘表及 `R / $` 双口径计算 4 大 KPI、累计盈利曲线 +「剔除违纪 F 级与 Scalp 对比曲线」+ 水下回撤序列、**近 100 单盈亏比（R 倍数）柱状与滚动 20 单胜率/期望值序列**、带周汇总的月度复盘日历热力数据
- [x] 2.4 实现深度分析与交易历史查询：任意双维度（时段/星期/品种/Market Cycle/Setup/持仓时长）2D 交叉热力矩阵、MAE/MFE 四象限散点、违纪代价（Tilt Cost）汇总，以及带分批成交明细展开的交易历史多条件筛选接口与完整定点数单测

## 3. 工作包 P3：复盘日志多工作表、单日6章节复盘、Notion/MD 导出与股票组合引擎（后端）

- **独占目录**：`internal/journal/**`、`internal/exporter/**`、`internal/stocks/**`
- **不许碰**：`internal/contracts/**`、`internal/db/**`、`frontend/**` 及其他业务包目录
- **依赖**：P0
- **完成标准**：`./scripts/verify.sh` 全绿，且多工作表隔离、红线自动判级、Notion/Markdown 导出包结构与股票 FIFO/拆股/净额对账单测全绿
- **风险**：中（股票拆股与对账净额核算精度）
- [x] 3.1 实现 `internal/journal`：多工作表（`workbooks`）新建/重命名/排序/归档、工作表内交易汇总列表、单日 6 章节深度复盘读写、6 项纪律红线实时越线计算与近 10 个交易日错误标签复发统计
- [x] 3.2 实现 `internal/exporter`：支持导出单篇复盘或整张工作表为本地 Markdown 压缩包（YAML Frontmatter + 正文 + `images/` 本地截图重写路径）及 Notion 兼容导入包（CSV 属性表 + 对应图文 Markdown 目录）及单测
- [x] 3.3 实现 `internal/stocks`：股票账户与 10 类标准会计活动流水 CRUD + CSV 导入（以 `net_amount` 锁死现金零尾差，`SPLIT` 按比例缩放历史未平仓批次）、FIFO/均价持仓明细与税批（Tax Lots）计算、单票止损/目标位距离、TWR/IRR 收益率与月度热力/股息归因、免费公开收盘价按需刷新（Stooq/Yahoo 带离线回退）及完整单测

## 4. 工作包 P4：日内统计总览（含近100单盈亏比图）、交易录入、深度分析与交易历史（前端）

- **独占目录**：`frontend/src/features/statistics/**`、`frontend/src/features/entry/**`、`frontend/src/features/analytics/**`、`frontend/src/features/history/**`
- **不许碰**：`frontend/src/contracts/**`、`frontend/src/components/layout/**`、`internal/**` 及其他前端 feature 目录
- **依赖**：P0
- **完成标准**：`./scripts/verify.sh` 全绿，深浅双主题与隐私模式下图表与交互完整无阻断诊断
- **风险**：普通
- [x] 4.1 实现 `统计总览` 页：4 张高信息密度 KPI 卡（等宽数字、缺 R 提醒）、TradingView `lightweight-charts` 双线对比盈利曲线 + 水下回撤副图、ECharts **「近 100 单盈亏比统计图」（红绿高对比柱 + 0/1R/2R 参考线 + 滚动胜率/期望值曲线 + 50/100/全部切换）**、带周汇总的月度守纪/违纪热力日历（点击跳入复盘日志对应日期）
- [x] 4.2 实现 `交易录入` 页：手工极速录单表单（选品种实时显示乘数/Tick 与预估 `1R`、支持展开多次分批加减仓动态行、支持直接手填 R/金额、入场纪律勾选、`Ctrl+V` 粘贴截图）+ CSV 导入 5 步向导（列映射、试算预览、批次记录）
- [x] 4.3 实现 `深度分析` 与 `交易历史` 页：双维交叉热力矩阵选择器与热力表、MAE/MFE 四象限散点图、违纪损失统计卡；全量交易历史筛选大表（点击展开原始成交腿明细、支持撤回导入批次）

## 5. 工作包 P5：复盘日志全体验（多表格页汇总 + 贴图笔记 + 单日6章节深度复盘 + 导出）（前端）

- **独占目录**：`frontend/src/features/journal/**`
- **不许碰**：`frontend/src/contracts/**`、`frontend/src/components/layout/**`、`internal/**` 及其他前端 feature 目录
- **依赖**：P0
- **完成标准**：`./scripts/verify.sh` 全绿，完整覆盖用户多表格页、点击进详情、贴图、导出 Notion/MD 及参考图 6 章节升级版（彻底消除原图竖排溢出与吸顶错位 Bug）
- **风险**：普通
- [x] 5.1 实现顶部「多表格页（Workbook Sheets）切换栏」（支持新建、重命名、设实盘/专练/模拟标签、归档）与「汇总记录表格视图」（展示日期、星期、时间、品种、方向、盈亏比 R、净盈亏、评级、缩略图；点击行丝滑打开单笔图文复盘详情抽屉；右上角配【导出 Markdown】【导出 Notion 包】按钮）
- [x] 5.2 实现「按交易日 6 章节深度复盘视图」：可折叠周/月历导航条、当日 A/B/C/F 评级与最佳单金卡、精准同步滚动的吸顶胶囊条、`01 总览与盘面分阶段叙事卡`、`02 关键交易时间线 + My Review 与外部参考图同屏大图灯箱 + 一键 AI 双语对照翻译抽屉`、`03 交易执行堆叠条与评语`、`04 行为纪律（支持越线溢出的 6 项红线仪表盘 + 近 10 日错误复发格）`、`05 复盘结论（What Worked/Didn't + 可执行教训 + 标准形态/原书双页码卡片选择器）`、`06 随手记（支持 Ctrl+V 直接粘贴截图的富文本/Markdown 编辑器）`

## 6. 工作包 P6：股票投资四页 + 设置与数据中心 + 跨边界真联调验收（前端 & 收口）

- **独占目录**：`frontend/src/features/stocks/**`、`frontend/src/features/settings/**`
- **不许碰**：`frontend/src/contracts/**`、`frontend/src/components/layout/**`、`internal/**` 及其他前端 feature 目录
- **依赖**：P0
- **完成标准**：`./scripts/verify.sh` 全绿，股票四页与设置中心全部接口真实打通
- **风险**：普通
- [x] 6.1 实现股票投资四页：`股票总览`（总净值、现金水位、对比 SPY/QQQ 走势图、行业/标的分布环图、集中度预警）、`持仓明细`（Open/Closed 切换、FIFO 税批下钻抽屉、止损/目标位距离、一键刷新现价与离线手动改价）、`收益分析`（TWR/IRR、月度收益热力图、资本利得与股息瀑布图）、`交易数据`（10 类流水记账、CSV 导入与余额对账校准）
- [x] 6.2 实现 `设置与数据中心` 页：品种规格表管理（预设 `GC/NQ/ES` 与新增自定义品种）、6 项个人交易纪律红线编辑器、标准形态/原书战法卡片库管理、通用 AI 接口配置与连通测试、股票板块显隐开关、一键导出/恢复完整 `.zip` 备份包

## 7. 整版真联调与独立审查收口（集成人与 HardReview）

- [x] 7.1 合入 P1～P6 全部工作包，编译生成本地单二进制程序并实跑真实 HTTP + SQLite 回环联调测试（覆盖：自定义品种新增 → 日内分批录单 → 多工作表复盘贴图 → 导出 Notion/Markdown 包校验 → 统计总览与近 100 单盈亏比聚合 → 股票买入拆股分红核算 → Windows/macOS 交叉编译验证）
- [x] 7.2 派 fresh `HardReview · GPT-6 Astra` 独立审查全量实现并清零全部 P0/P1 问题，最终跑通 `./scripts/verify.sh`、`./scripts/verify-e2e.sh` 与 `openspec validate` 交付用户验收
