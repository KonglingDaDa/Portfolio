package contracts

type AnalyticsDimension string

const (
	AnalyticsDimensionSymbol       AnalyticsDimension = "SYMBOL"
	AnalyticsDimensionSession      AnalyticsDimension = "SESSION"
	AnalyticsDimensionWeekday      AnalyticsDimension = "WEEKDAY"
	AnalyticsDimensionMarketCycle  AnalyticsDimension = "MARKET_CYCLE"
	AnalyticsDimensionSetup        AnalyticsDimension = "SETUP"
	AnalyticsDimensionHoldDuration AnalyticsDimension = "HOLD_DURATION"
	AnalyticsDimensionDirection    AnalyticsDimension = "DIRECTION"
	AnalyticsDimensionAdherence    AnalyticsDimension = "ADHERENCE"
	AnalyticsDimensionTradeStyle   AnalyticsDimension = "TRADE_STYLE"
	AnalyticsDimensionCloseOutcome AnalyticsDimension = "CLOSE_OUTCOME"
)

// AnalyticsFilter: Omitted WorkbookID means merge unarchived LIVE workbooks included in stats. Dates are inclusive.
type AnalyticsFilter struct {
	WorkbookID *string    `json:"workbook_id,omitempty"`
	DateFrom   *string    `json:"date_from,omitempty"`
	DateTo     *string    `json:"date_to,omitempty"`
	Symbol     *string    `json:"symbol,omitempty"`
	Direction  *Direction `json:"direction,omitempty"`
	Unit       *Unit      `json:"unit,omitempty"`
}

// OverviewKPIs: Money and R values use the requested Unit. Rate fields are percentages (0–100); ratios are unitless. Undefined metrics are null.
type OverviewKPIs struct {
	TradeCount       int      `json:"trade_count"`
	ValidRCount      int      `json:"valid_r_count"`
	MissingRCount    int      `json:"missing_r_count"`
	MissingRNetPnL   Decimal  `json:"missing_r_net_pnl"`
	Wins             int      `json:"wins"`
	Losses           int      `json:"losses"`
	BreakEven        int      `json:"break_even"`
	NetPnL           Decimal  `json:"net_pnl"`
	MaxDrawdown      Decimal  `json:"max_drawdown"`
	WinRate          *Decimal `json:"win_rate"`
	DailyWinRate     *Decimal `json:"daily_win_rate"`
	PayoffRatio      *Decimal `json:"payoff_ratio"`
	ProfitFactor     *Decimal `json:"profit_factor"`
	DailyPayoffRatio *Decimal `json:"daily_payoff_ratio"`
	AvgWin           *Decimal `json:"avg_win"`
	AvgLoss          *Decimal `json:"avg_loss"`
	Expectancy       *Decimal `json:"expectancy"`
}

type EquityPoint struct {
	TradeID          string     `json:"trade_id"`
	TradingDay       string     `json:"trading_day"`
	ClosedAt         *Timestamp `json:"closed_at"`
	TradeValue       Decimal    `json:"trade_value"`
	Actual           Decimal    `json:"actual"`
	Filtered         Decimal    `json:"filtered"`
	Drawdown         Decimal    `json:"drawdown"`
	FilteredDrawdown Decimal    `json:"filtered_drawdown"`
	Excluded         bool       `json:"excluded"`
}

type Last100RBar struct {
	TradeID           string       `json:"trade_id"`
	Symbol            string       `json:"symbol"`
	TradingDay        string       `json:"trading_day"`
	NetPnL            Decimal      `json:"net_pnl"`
	RealizedR         Decimal      `json:"realized_r"`
	Grade             Grade        `json:"grade"`
	CloseOutcome      CloseOutcome `json:"close_outcome"`
	RollingWinRate    *Decimal     `json:"rolling_win_rate"`
	RollingExpectancy *Decimal     `json:"rolling_expectancy"`
}

type CalendarDay struct {
	TradingDay string   `json:"trading_day"`
	Grade      Grade    `json:"grade"`
	NetPnL     Decimal  `json:"net_pnl"`
	RealizedR  *Decimal `json:"realized_r"`
	TradeCount int      `json:"trade_count"`
}

type CalendarWeek struct {
	WeekStart  string            `json:"week_start"`
	Days       List[CalendarDay] `json:"days"`
	NetPnL     Decimal           `json:"net_pnl"`
	RealizedR  *Decimal          `json:"realized_r"`
	TradeCount int               `json:"trade_count"`
}

type DailyPnLPoint struct {
	TradingDay string  `json:"trading_day"`
	Value      Decimal `json:"value"`
	Filtered   Decimal `json:"filtered"`
	TradeCount int     `json:"trade_count"`
}

type Overview struct {
	Unit     Unit                `json:"unit"`
	KPIs     OverviewKPIs        `json:"kp_is"`
	Equity   List[EquityPoint]   `json:"equity"`
	DailyPnL List[DailyPnLPoint] `json:"daily_pnl"`
}

type LastRFilter struct {
	AnalyticsFilter
	Limit *int `json:"limit,omitempty"`
}

type CalendarFilter struct {
	AnalyticsFilter
	Month string `json:"month"`
}

type CalendarMonth struct {
	Month             string             `json:"month"`
	Weeks             List[CalendarWeek] `json:"weeks"`
	DisciplinedDays   int                `json:"disciplined_days"`
	DisciplinedNetPnL Decimal            `json:"disciplined_net_pnl"`
	DisciplinedR      *Decimal           `json:"disciplined_r"`
	ViolatedDays      int                `json:"violated_days"`
	ViolatedNetPnL    Decimal            `json:"violated_net_pnl"`
	ViolatedR         *Decimal           `json:"violated_r"`
}

type CrossMatrixFilter struct {
	AnalyticsFilter
	X AnalyticsDimension `json:"x"`
	Y AnalyticsDimension `json:"y"`
}

type CrossMatrixCell struct {
	X            string   `json:"x"`
	Y            string   `json:"y"`
	TradeCount   int      `json:"trade_count"`
	WinRate      *Decimal `json:"win_rate"`
	ProfitFactor *Decimal `json:"profit_factor"`
	NetPnL       Decimal  `json:"net_pnl"`
}

type CrossMatrix2D struct {
	Unit    Unit                  `json:"unit"`
	X       AnalyticsDimension    `json:"x"`
	Y       AnalyticsDimension    `json:"y"`
	XLabels List[string]          `json:"x_labels"`
	YLabels List[string]          `json:"y_labels"`
	Cells   List[CrossMatrixCell] `json:"cells"`
}

type BreakdownFilter struct {
	AnalyticsFilter
	Dimension AnalyticsDimension `json:"dimension"`
}

// DimensionBucket uses the requested unit and the same rate and null conventions as OverviewKPIs.
// In SETUP and MARKET_CYCLE, UNSET means empty. Literal sentinel names and
// labels starting with a backslash are prefixed with a backslash.
type DimensionBucket struct {
	Key          string   `json:"key"`
	TradeCount   int      `json:"trade_count"`
	Wins         int      `json:"wins"`
	Losses       int      `json:"losses"`
	BreakEven    int      `json:"break_even"`
	WinRate      *Decimal `json:"win_rate"`
	AvgWin       *Decimal `json:"avg_win"`
	AvgLoss      *Decimal `json:"avg_loss"`
	PayoffRatio  *Decimal `json:"payoff_ratio"`
	ProfitFactor *Decimal `json:"profit_factor"`
	Expectancy   *Decimal `json:"expectancy"`
	NetPnL       Decimal  `json:"net_pnl"`
}

type StreakSummary struct {
	MaxWinStreak  int `json:"max_win_streak"`
	MaxLossStreak int `json:"max_loss_streak"`
	// CurrentStreak is positive for wins and negative for losses.
	CurrentStreak int      `json:"current_streak"`
	AvgMFER       *Decimal `json:"avg_mfe_r"`
	AvgMAER       *Decimal `json:"avg_mae_r"`
	// AvgCaptureRatio is mean RealizedR / MFER for observations with MFER >= 1.
	AvgCaptureRatio *Decimal `json:"avg_capture_ratio"`
}

type DimensionBreakdown struct {
	Unit      Unit                  `json:"unit"`
	Dimension AnalyticsDimension    `json:"dimension"`
	Buckets   List[DimensionBucket] `json:"buckets"`
	Streaks   StreakSummary         `json:"streaks"`
}

type MAEMFEScatterPoint struct {
	TradeID    string    `json:"trade_id"`
	Symbol     string    `json:"symbol"`
	TradingDay string    `json:"trading_day"`
	MAER       Decimal   `json:"mae_r"`
	MFER       Decimal   `json:"mfe_r"`
	RealizedR  *Decimal  `json:"realized_r"`
	Direction  Direction `json:"direction"`
	Grade      Grade     `json:"grade"`
}

type TiltSummary struct {
	Unit              Unit    `json:"unit"`
	OnPlanTradeCount  int     `json:"on_plan_trade_count"`
	OffPlanTradeCount int     `json:"off_plan_trade_count"`
	UnratedTradeCount int     `json:"unrated_trade_count"`
	OnPlanPnL         Decimal `json:"on_plan_pnl"`
	OffPlanPnL        Decimal `json:"off_plan_pnl"`
	TiltCost          Decimal `json:"tilt_cost"`
}
