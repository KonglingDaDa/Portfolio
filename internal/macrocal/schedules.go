package macrocal

// Official 2024–2027 U.S. macroeconomic schedules compiled from:
//   - Board of Governors of the Federal Reserve System (federalreserve.gov FOMC calendars)
//   - U.S. Bureau of Labor Statistics (bls.gov CPI & Employment Situation schedules,
//     including holiday shifts and Oct–Nov 2025 rescheduled releases)
//   - U.S. Bureau of Economic Analysis (bea.gov Personal Income and Outlays / PCE schedules)
//   - CME Group / NYSE / OCC Equity Index Roll & Expiration calendars

type fomcEntry struct {
	day      string
	hasSEP   bool
	strategy bool
}

var fomcSchedule2024To2027 = []fomcEntry{
	// 2024 (Nov meeting shifted to Wednesday–Thursday Nov 6–7 due to Nov 5 U.S. Election)
	{day: "2024-01-31", hasSEP: false},
	{day: "2024-03-20", hasSEP: true},
	{day: "2024-05-01", hasSEP: false},
	{day: "2024-06-12", hasSEP: true},
	{day: "2024-07-31", hasSEP: false},
	{day: "2024-09-18", hasSEP: true},
	{day: "2024-11-07", hasSEP: false},
	{day: "2024-12-18", hasSEP: true},

	// 2025
	{day: "2025-01-29", hasSEP: false},
	{day: "2025-03-19", hasSEP: true},
	{day: "2025-05-07", hasSEP: false},
	{day: "2025-06-18", hasSEP: true},
	{day: "2025-07-30", hasSEP: false},
	{day: "2025-09-17", hasSEP: true},
	{day: "2025-10-29", hasSEP: false},
	{day: "2025-12-10", hasSEP: true},

	// 2026
	{day: "2026-01-28", hasSEP: false},
	{day: "2026-03-18", hasSEP: true},
	{day: "2026-04-29", hasSEP: false},
	{day: "2026-06-17", hasSEP: true},
	{day: "2026-07-29", hasSEP: false},
	{day: "2026-09-16", hasSEP: true},
	{day: "2026-10-28", hasSEP: false},
	{day: "2026-12-09", hasSEP: true},

	// 2027 (per Fed revised 2027 schedule: Oct 26–27 is Strategy Meeting; Nov 16–17 is Policy Decision)
	{day: "2027-01-27", hasSEP: false},
	{day: "2027-03-17", hasSEP: true},
	{day: "2027-04-28", hasSEP: false},
	{day: "2027-06-09", hasSEP: true},
	{day: "2027-07-28", hasSEP: false},
	{day: "2027-09-15", hasSEP: true},
	{day: "2027-10-27", hasSEP: false, strategy: true},
	{day: "2027-11-17", hasSEP: true},
}

var cpiSchedule2024To2027 = []string{
	// 2024
	"2024-01-11", "2024-02-13", "2024-03-12", "2024-04-10",
	"2024-05-15", "2024-06-12", "2024-07-11", "2024-08-14",
	"2024-09-11", "2024-10-10", "2024-11-13", "2024-12-11",
	// 2025 (Oct 24 & Dec 18 reflect official BLS rescheduled dates)
	"2025-01-15", "2025-02-12", "2025-03-12", "2025-04-10",
	"2025-05-13", "2025-06-11", "2025-07-15", "2025-08-12",
	"2025-09-11", "2025-10-24", "2025-12-18",
	// 2026
	"2026-01-13", "2026-02-13", "2026-03-11", "2026-04-10",
	"2026-05-12", "2026-06-10", "2026-07-14", "2026-08-12",
	"2026-09-11", "2026-10-14", "2026-11-10", "2026-12-10",
	// 2027
	"2027-01-13", "2027-02-11", "2027-03-10", "2027-04-13",
	"2027-05-12", "2027-06-10", "2027-07-14", "2027-08-11",
	"2027-09-14", "2027-10-14", "2027-11-10", "2027-12-10",
}

var pceSchedule2024To2027 = []string{
	// 2024
	"2024-01-26", "2024-02-29", "2024-03-29", "2024-04-26",
	"2024-05-31", "2024-06-28", "2024-07-26", "2024-08-30",
	"2024-09-27", "2024-10-31", "2024-11-27", "2024-12-20",
	// 2025
	"2025-01-31", "2025-02-28", "2025-03-28", "2025-04-30",
	"2025-05-30", "2025-06-27", "2025-07-31", "2025-08-29",
	"2025-09-26", "2025-12-05", "2025-12-23",
	// 2026 (Jan 22, Feb 20, Mar 13, Apr 9 catch-up schedule + standard monthly dates)
	"2026-01-22", "2026-02-20", "2026-03-13", "2026-04-09",
	"2026-04-30", "2026-05-28", "2026-06-25", "2026-07-30",
	"2026-08-26", "2026-09-30", "2026-10-29", "2026-11-25", "2026-12-23",
	// 2027
	"2027-01-28", "2027-02-25", "2027-03-31", "2027-04-29",
	"2027-05-27", "2027-06-25", "2027-07-29", "2027-08-25",
	"2027-09-30", "2027-10-28", "2027-11-24", "2027-12-22",
}

var nfpSchedule2024To2027 = []string{
	// 2024
	"2024-01-05", "2024-02-02", "2024-03-08", "2024-04-05",
	"2024-05-03", "2024-06-07", "2024-07-05", "2024-08-02",
	"2024-09-06", "2024-10-04", "2024-11-01", "2024-12-06",
	// 2025 (Jul 3 Thursday before Independence Day; Nov 20 & Dec 16 rescheduled releases)
	"2025-01-10", "2025-02-07", "2025-03-07", "2025-04-04",
	"2025-05-02", "2025-06-06", "2025-07-03", "2025-08-01",
	"2025-09-05", "2025-11-20", "2025-12-16",
	// 2026 (Feb 11 rescheduled Jan report; Jul 2 Thursday before Jul 3 Independence Day observed)
	"2026-01-09", "2026-02-11", "2026-03-06", "2026-04-03",
	"2026-05-08", "2026-06-05", "2026-07-02", "2026-08-07",
	"2026-09-04", "2026-10-02", "2026-11-06", "2026-12-04",
	// 2027
	"2027-01-08", "2027-02-05", "2027-03-05", "2027-04-02",
	"2027-05-07", "2027-06-04", "2027-07-02", "2027-08-06",
	"2027-09-03", "2027-10-08", "2027-11-05", "2027-12-03",
}

const (
	hintFOMCDecision = "14:00 ET 利率声明与 14:30 ET 主席发布会构成典型双阶段扫损结构：早盘易陷窄幅震荡区间（Tight Trading Range），14:00 首波脉冲常在 14:30 讲话初期走出 Failed Breakout 双向扫止损；建议 13:50–14:35 ET 降仓或观望，待 5m 确认 K 线闭合、Always-In 方向明朗后再做 Breakout Pullback 或 Second Entry。"
	hintFOMCStrategy = "美联储货币政策框架专题会议日：虽非常规利率调整窗口，但午后官方纪要或框架声明仍可能引发长端美债收益率与股指期货波动，尾盘需留意机构仓位再平衡。"
	hintCPI          = "08:30 ET CPI 公布前后期货盘口点差骤扩、滑点失真且假突破（Failed Breakout）频发；09:30 ET 美股开盘前务必核查数据巨量 K 线是否已透支日均波幅（ADR），若开盘远离 20EMA 切忌市价盲目追单，优先等待 Opening Reversal 或回踩均线的 H2/L2。"
	hintPCE          = "08:30 ET 美联储核心通胀锚 PCE 公布，盘前股指期货易出现方向性跳空或测试前日高低点（Prior H/L）；开盘前应检查盘前脉冲属 Measuring Gap 还是 Exhaustion Gap，避免在第一腿末端追进 Final Flag。"
	hintNFP          = "08:30 ET 非农就业与时薪增速同步落地，常在数分钟内上下双向扫穿盘前高低点（Big Up, Big Down → Trading Range）；09:30 ET 开盘前须评估数据 K 线长影线比例，若双向重叠度高则早盘大概率延续宽幅震荡，宜高抛低吸（BLSHS）而非突破追单。"
	hintQuadWitching = "美股四巫日暨季度衍生品集中交割：09:30 ET 股指期货最终结算价（SOQ）竞价与 15:00–16:00 ET 期权 Gamma 钉住效应（Pinning）显著，盘中易现巨量窄幅拉锯与尾盘 MOC 失衡急拉急砸；午后慎做窄止损突破单，谨防整数关口反复假突破。"
	hintRollDate     = "CME 股指期货（ES/MES、NQ/MNQ）季月主力官方切换日（Customary Roll Date）：流动性由近月迁往远月新主力，前后合约存在基差跳空（Roll Gap）；录入与复盘请核对合约代码与图表连续复权基准，避免跨月价差扭曲止损点数与前高前低关键位。"
	hintRollWeek     = "处于 CME 股指期货季月换月周（Roll Week）：近月未平仓合约持续移仓至下季主力，跨期价差单（Calendar Spread）占比抬升，盘口挂单厚度易出现非方向性撤换；实盘与复盘请确认下单合约月份与看盘图表完全一致。"
)
