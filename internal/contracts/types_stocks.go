package contracts

type StockActivityType string

const (
	StockActivityTypeBuy        StockActivityType = "BUY"
	StockActivityTypeSell       StockActivityType = "SELL"
	StockActivityTypeDividend   StockActivityType = "DIVIDEND"
	StockActivityTypeDrip       StockActivityType = "DRIP"
	StockActivityTypeSplit      StockActivityType = "SPLIT"
	StockActivityTypeDeposit    StockActivityType = "DEPOSIT"
	StockActivityTypeWithdrawal StockActivityType = "WITHDRAWAL"
	StockActivityTypeFee        StockActivityType = "FEE"
	StockActivityTypeTax        StockActivityType = "TAX"
	StockActivityTypeInterest   StockActivityType = "INTEREST"
)

type QuoteSource string

const (
	QuoteSourceStooq  QuoteSource = "STOOQ"
	QuoteSourceYahoo  QuoteSource = "YAHOO"
	QuoteSourceManual QuoteSource = "MANUAL"
	QuoteSourceImport QuoteSource = "IMPORT" // Same priority as public sources; cannot overwrite MANUAL.
)

type HoldingStatus string

const (
	HoldingStatusOpen   HoldingStatus = "OPEN"
	HoldingStatusClosed HoldingStatus = "CLOSED"
)

type StockAccountInput struct {
	Name       string `json:"name"`
	Currency   string `json:"currency"`
	IsArchived bool   `json:"is_archived"`
}

type StockAccount struct {
	StockAccountInput
	ID        string    `json:"id"`
	CreatedAt Timestamp `json:"created_at"`
}

// StockActivityInput: NetAmount is the signed cash delta in account currency. SplitRatio is new shares divided by old shares.
type StockActivityInput struct {
	AccountID    string            `json:"account_id"`
	Symbol       *string           `json:"symbol"`
	ActivityType StockActivityType `json:"activity_type"`
	OccurredAt   Timestamp         `json:"occurred_at"`
	Qty          *Decimal          `json:"qty"`
	Price        *Decimal          `json:"price"`
	Fee          Decimal           `json:"fee"`
	NetAmount    Decimal           `json:"net_amount"`
	SplitRatio   *Decimal          `json:"split_ratio"`
	NotesMD      string            `json:"notes_md"`
}

type StockActivity struct {
	StockActivityInput
	ID            string    `json:"id"`
	ImportBatchID *string   `json:"import_batch_id"`
	CreatedAt     Timestamp `json:"created_at"`
}

type StockActivityFilter struct {
	ActivityTypes *string            `json:"activity_types,omitempty"`
	Q             *string            `json:"q,omitempty"`
	AccountID     *string            `json:"account_id,omitempty"`
	DateFrom      *string            `json:"date_from,omitempty"`
	DateTo        *string            `json:"date_to,omitempty"`
	Symbol        *string            `json:"symbol,omitempty"`
	ActivityType  *StockActivityType `json:"activity_type,omitempty"`
	Limit         *int               `json:"limit,omitempty"`
	Offset        *int               `json:"offset,omitempty"`
}

type StockActivityPage struct {
	TypeTotals   List[StockActivityTypeTotal] `json:"type_totals"`   // Before pagination and activity type filtering.
	SymbolCounts List[StockSymbolCount]       `json:"symbol_counts"` // Before pagination, after all filters.
	Activities   List[StockActivity]          `json:"activities"`
	Total        int                          `json:"total"`
}

type StockCSVImportInput struct {
	AccountID     string            `json:"account_id"`
	Filename      string            `json:"filename"`
	CSV           string            `json:"csv"`
	SourceFormat  CSVSourceFormat   `json:"source_format"`
	ColumnMapping map[string]string `json:"column_mapping,omitempty"`
	DateTimeZone  *string           `json:"date_time_zone,omitempty"`
}

type StockCSVImportPreview struct {
	RowCount   int                      `json:"row_count"`
	Activities List[StockActivityInput] `json:"activities"`
	Issues     List[CSVImportIssue]     `json:"issues"`
	NetAmount  Decimal                  `json:"net_amount"`
}

type StockCSVImportCommit struct {
	Batch         ImportBatch `json:"batch"`
	ActivityCount int         `json:"activity_count"`
	Duplicate     bool        `json:"duplicate"`
}

type StockCSVImportRollback struct {
	BatchID           string `json:"batch_id"`
	DeletedActivities int    `json:"deleted_activities"`
}

type StockQuoteInput struct {
	QuoteDate  string  `json:"quote_date"`
	ClosePrice Decimal `json:"close_price"`
	Currency   string  `json:"currency"`
}

type StockQuote struct {
	StockQuoteInput
	Symbol    string      `json:"symbol"`
	Source    QuoteSource `json:"source"`
	UpdatedAt Timestamp   `json:"updated_at"`
}

type StockPositionPlanInput struct {
	StopPrice   *Decimal `json:"stop_price"`
	TargetPrice *Decimal `json:"target_price"`
	NotesMD     string   `json:"notes_md"`
}

type StockPositionPlan struct {
	StockPositionPlanInput
	AccountID string    `json:"account_id"`
	Symbol    string    `json:"symbol"`
	UpdatedAt Timestamp `json:"updated_at"`
}

type HoldingLot struct {
	ID             string    `json:"id"`
	OpenActivityID string    `json:"open_activity_id"`
	OpenedAt       Timestamp `json:"opened_at"`
	OriginalQty    Decimal   `json:"original_qty"`
	RemainingQty   Decimal   `json:"remaining_qty"`
	CostBasis      Decimal   `json:"cost_basis"`
	UnitCost       Decimal   `json:"unit_cost"`
}

type HoldingFilter struct {
	AccountID *string        `json:"account_id,omitempty"`
	Status    *HoldingStatus `json:"status,omitempty"`
}

type HoldingPosition struct {
	PrevClose          *Decimal           `json:"prev_close"` // On the same share basis as LatestPrice.
	DayChangePct       *Decimal           `json:"day_change_pct"`
	DayPnL             *Decimal           `json:"day_pnl"`              // Current shares times close-to-close price change.
	PortfolioWeightPct *Decimal           `json:"portfolio_weight_pct"` // Market value as a share of net worth including cash.
	FirstOpenedAt      *Timestamp         `json:"first_opened_at"`
	LastActivityAt     *Timestamp         `json:"last_activity_at"` // For closed positions, the final sale timestamp.
	AccountID          string             `json:"account_id"`
	Symbol             string             `json:"symbol"`
	Name               string             `json:"name"`
	Status             HoldingStatus      `json:"status"`
	Qty                Decimal            `json:"qty"`
	AvgCost            *Decimal           `json:"avg_cost"`
	CostBasis          Decimal            `json:"cost_basis"`
	LatestPrice        *Decimal           `json:"latest_price"`
	Quote              *StockQuote        `json:"quote"`
	MarketValue        *Decimal           `json:"market_value"`
	UnrealizedPnL      *Decimal           `json:"unrealized_pnl"`
	UnrealizedPct      *Decimal           `json:"unrealized_pct"`
	RealizedPnL        Decimal            `json:"realized_pnl"`
	RealizedPct        *Decimal           `json:"realized_pct"`
	NetDividends       Decimal            `json:"net_dividends"`
	TaxWithheld        Decimal            `json:"tax_withheld"`
	WeightPct          *Decimal           `json:"weight_pct"`
	StopDistancePct    *Decimal           `json:"stop_distance_pct"`
	TargetDistancePct  *Decimal           `json:"target_distance_pct"`
	Plan               *StockPositionPlan `json:"plan"`
	Lots               List[HoldingLot]   `json:"lots"`
}

type StockFilter struct {
	AccountID *string `json:"account_id,omitempty"`
	DateFrom  *string `json:"date_from,omitempty"`
	DateTo    *string `json:"date_to,omitempty"`
	Benchmark *string `json:"benchmark,omitempty"`
}

type StockEquityPoint struct {
	InvestedCapital    *Decimal `json:"invested_capital"` // Opening NAV plus cumulative external cash flows.
	Date               string   `json:"date"`
	NetWorth           *Decimal `json:"net_worth"`
	DrawdownPct        *Decimal `json:"drawdown_pct"`
	PortfolioReturnPct *Decimal `json:"portfolio_return_pct"`
	SPYReturnPct       *Decimal `json:"spy_return_pct"`
	QQQReturnPct       *Decimal `json:"qqq_return_pct"`
}

type StockAllocation struct {
	Dimension   string  `json:"dimension"`
	Key         string  `json:"key"`
	Label       string  `json:"label"`
	MarketValue Decimal `json:"market_value"`
	WeightPct   Decimal `json:"weight_pct"`
}

type ConcentrationWarning struct {
	Symbol       string  `json:"symbol"`
	WeightPct    Decimal `json:"weight_pct"`
	ThresholdPct Decimal `json:"threshold_pct"`
}

type StockOverview struct {
	CostBasis           *Decimal                   `json:"cost_basis"` // Remaining FIFO basis.
	NetDeposits         Decimal                    `json:"net_deposits"`
	UnrealizedChange    *Decimal                   `json:"unrealized_change"` // Change in unrealized P&L across the range.
	Income              Decimal                    `json:"income"`            // Dividends and interest, before taxes.
	Costs               Decimal                    `json:"costs"`             // Nontrading fees and taxes; trading fees are in P&L.
	TWR                 *Decimal                   `json:"twr"`
	MaxDrawdownPct      *Decimal                   `json:"max_drawdown_pct"` // Positive drawdown magnitude.
	DayPnLDate          *string                    `json:"day_pnl_date"`
	DayPnLBaseDate      *string                    `json:"day_pnl_base_date"`
	QuoteAsOf           *string                    `json:"quote_as_of"`         // Latest close date observed for open holdings or benchmarks.
	StaleQuoteSymbols   List[string]               `json:"stale_quote_symbols"` // Open symbols missing a close or behind by at least two observed sessions.
	Currency            string                     `json:"currency"`
	NetWorth            *Decimal                   `json:"net_worth"`
	MarketValue         *Decimal                   `json:"market_value"`
	Cash                Decimal                    `json:"cash"`
	CashPct             *Decimal                   `json:"cash_pct"`
	RealizedPnL         Decimal                    `json:"realized_pnl"`
	UnrealizedPnL       *Decimal                   `json:"unrealized_pnl"`
	DayPnL              *Decimal                   `json:"day_pnl"`
	TotalPnL            *Decimal                   `json:"total_pnl"`
	Equity              List[StockEquityPoint]     `json:"equity"`
	Allocations         List[StockAllocation]      `json:"allocations"`
	Warnings            List[ConcentrationWarning] `json:"warnings"`
	MissingQuoteSymbols List[string]               `json:"missing_quote_symbols"`
}

type StockMonthlyReturn struct {
	PnL          *Decimal `json:"pnl"` // NAV change less external cash flows.
	SPYReturnPct *Decimal `json:"spy_return_pct"`
	QQQReturnPct *Decimal `json:"qqq_return_pct"`
	Partial      bool     `json:"partial"` // Month truncated by range or available history.
	Month        string   `json:"month"`
	ReturnPct    *Decimal `json:"return_pct"`
}

// When valued, end = start + deposits + realized + unrealized change + dividends + interest - other fees - taxes.
type StockAttribution struct {
	RealizedPnL      Decimal  `json:"realized_pnl"`      // After trading fees.
	UnrealizedChange *Decimal `json:"unrealized_change"` // After trading fees.
	TradingFees      Decimal  `json:"trading_fees"`      // Already included in realized and unrealized P&L.
	OtherFees        Decimal  `json:"other_fees"`        // Standalone FEE activities.
	StartValue       *Decimal `json:"start_value"`
	EndValue         *Decimal `json:"end_value"`
	NetDeposits      Decimal  `json:"net_deposits"`
	CapitalGains     *Decimal `json:"capital_gains"`
	NetDividends     Decimal  `json:"net_dividends"`
	Fees             Decimal  `json:"fees"`
	Taxes            Decimal  `json:"taxes"`
	Interest         Decimal  `json:"interest"`
}

type StockMonthlyDividend struct {
	Month        string  `json:"month"`
	NetDividends Decimal `json:"net_dividends"`
	Interest     Decimal `json:"interest"`
}

type StockContribution struct {
	Symbol        string   `json:"symbol"`
	RealizedPnL   Decimal  `json:"realized_pnl"`
	UnrealizedPnL *Decimal `json:"unrealized_pnl"`
	NetDividends  Decimal  `json:"net_dividends"`
	TaxWithheld   Decimal  `json:"tax_withheld"`
}

// StockPerformance: TWR, IRR, and monthly returns are percentages, not 0–1 fractions.
type StockPerformance struct {
	Risk             List[StockRiskMetrics]     `json:"risk"`
	RiskFreePct      Decimal                    `json:"risk_free_pct"`
	Currency         string                     `json:"currency"`
	TWR              *Decimal                   `json:"twr"`
	IRR              *Decimal                   `json:"irr"`
	MaxDrawdownPct   *Decimal                   `json:"max_drawdown_pct"`
	Equity           List[StockEquityPoint]     `json:"equity"`
	MonthlyReturns   List[StockMonthlyReturn]   `json:"monthly_returns"`
	MonthlyDividends List[StockMonthlyDividend] `json:"monthly_dividends"`
	Attribution      StockAttribution           `json:"attribution"`
	Contributions    List[StockContribution]    `json:"contributions"`
}

type StockQuoteFilter struct {
	Symbols  *string `json:"symbols,omitempty"`
	DateFrom *string `json:"date_from,omitempty"`
	DateTo   *string `json:"date_to,omitempty"`
	Adjust   *string `json:"adjust,omitempty"`
}

type StockQuotePoint struct {
	StockQuote
	AdjustedClose Decimal `json:"adjusted_close"` // Close on the requested share basis; raw when adjust is omitted.
}

type QuoteBackfillRequest struct {
	Symbols  List[string] `json:"symbols"`
	DateFrom string       `json:"date_from"`
}

type QuoteBackfillItem struct {
	Symbol        string    `json:"symbol"`
	Inserted      int       `json:"inserted"`
	KeptManual    int       `json:"kept_manual"`
	FirstDate     *string   `json:"first_date"`
	LastDate      *string   `json:"last_date"`
	SplitsApplied int       `json:"splits_applied"`
	Error         *APIError `json:"error"`
}

type QuoteImportInput struct {
	Filename string `json:"filename"`
	CSV      string `json:"csv"`
}

type QuoteImportResult struct {
	Rows       int                  `json:"rows"`
	Upserted   int                  `json:"upserted"`
	KeptManual int                  `json:"kept_manual"`
	Issues     List[CSVImportIssue] `json:"issues"`
}

type StockActivityTypeTotal struct {
	ActivityType StockActivityType `json:"activity_type"`
	Count        int               `json:"count"`
	NetAmount    Decimal           `json:"net_amount"`
	Fee          Decimal           `json:"fee"`
}

type StockSymbolCount struct {
	Symbol string `json:"symbol"`
	Count  int    `json:"count"`
}

type StockActivityDryRunInput struct {
	ActivityID *string            `json:"activity_id"`
	Input      StockActivityInput `json:"input"`
}

type StockLotUse struct {
	LotID     string    `json:"lot_id"`
	OpenedAt  Timestamp `json:"opened_at"`
	Qty       Decimal   `json:"qty"`
	CostBasis Decimal   `json:"cost_basis"`
}

type StockActivityImpact struct {
	CashBefore    Decimal           `json:"cash_before"`
	CashAfter     Decimal           `json:"cash_after"`
	QtyBefore     Decimal           `json:"qty_before"`
	QtyAfter      Decimal           `json:"qty_after"`
	AvgCostBefore *Decimal          `json:"avg_cost_before"`
	AvgCostAfter  *Decimal          `json:"avg_cost_after"`
	RealizedPnL   *Decimal          `json:"realized_pnl"`
	LotsConsumed  List[StockLotUse] `json:"lots_consumed"`
	Error         *APIError         `json:"error"` // Application-level validation error; transport status is 200.
}

// StockRiskMetrics are non-monetary statistics computed in float64.
type StockRiskMetrics struct {
	Series           string   `json:"series"` // PORTFOLIO, SPY or QQQ.
	ObservedDays     int      `json:"observed_days"`
	CAGRPct          *Decimal `json:"cagr_pct"`
	VolatilityPct    *Decimal `json:"volatility_pct"`
	Sharpe           *Decimal `json:"sharpe"`
	Sortino          *Decimal `json:"sortino"`
	Calmar           *Decimal `json:"calmar"`
	BestDayPct       *Decimal `json:"best_day_pct"`
	WorstDayPct      *Decimal `json:"worst_day_pct"`
	BestMonthPct     *Decimal `json:"best_month_pct"`
	WorstMonthPct    *Decimal `json:"worst_month_pct"`
	PositiveMonths   int      `json:"positive_months"`
	TotalMonths      int      `json:"total_months"`
	MaxDrawdownPct   *Decimal `json:"max_drawdown_pct"`
	DrawdownPeak     *string  `json:"drawdown_peak"`
	DrawdownTrough   *string  `json:"drawdown_trough"`
	DrawdownRecovery *string  `json:"drawdown_recovery"`
	Beta             *Decimal `json:"beta"`
	Correlation      *Decimal `json:"correlation"`
	UpCapturePct     *Decimal `json:"up_capture_pct"`
	DownCapturePct   *Decimal `json:"down_capture_pct"`
	TrackingErrorPct *Decimal `json:"tracking_error_pct"`
	InformationRatio *Decimal `json:"information_ratio"`
}

type QuoteRefreshRequest struct {
	Symbols List[string] `json:"symbols"`
}

type QuoteRefreshItem struct {
	Symbol    string      `json:"symbol"`
	Quote     *StockQuote `json:"quote"`
	UsedCache bool        `json:"used_cache"`
	Error     *APIError   `json:"error"`
}

type QuoteRefresh struct {
	Results List[QuoteRefreshItem] `json:"results"`
}
