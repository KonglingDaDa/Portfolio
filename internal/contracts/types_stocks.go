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
	AccountID    *string            `json:"account_id,omitempty"`
	DateFrom     *string            `json:"date_from,omitempty"`
	DateTo       *string            `json:"date_to,omitempty"`
	Symbol       *string            `json:"symbol,omitempty"`
	ActivityType *StockActivityType `json:"activity_type,omitempty"`
	Limit        *int               `json:"limit,omitempty"`
	Offset       *int               `json:"offset,omitempty"`
}

type StockActivityPage struct {
	Activities List[StockActivity] `json:"activities"`
	Total      int                 `json:"total"`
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
	AccountID         string             `json:"account_id"`
	Symbol            string             `json:"symbol"`
	Name              string             `json:"name"`
	Status            HoldingStatus      `json:"status"`
	Qty               Decimal            `json:"qty"`
	AvgCost           *Decimal           `json:"avg_cost"`
	CostBasis         Decimal            `json:"cost_basis"`
	LatestPrice       *Decimal           `json:"latest_price"`
	Quote             *StockQuote        `json:"quote"`
	MarketValue       *Decimal           `json:"market_value"`
	UnrealizedPnL     *Decimal           `json:"unrealized_pnl"`
	UnrealizedPct     *Decimal           `json:"unrealized_pct"`
	RealizedPnL       Decimal            `json:"realized_pnl"`
	RealizedPct       *Decimal           `json:"realized_pct"`
	NetDividends      Decimal            `json:"net_dividends"`
	WeightPct         *Decimal           `json:"weight_pct"`
	StopDistancePct   *Decimal           `json:"stop_distance_pct"`
	TargetDistancePct *Decimal           `json:"target_distance_pct"`
	Plan              *StockPositionPlan `json:"plan"`
	Lots              List[HoldingLot]   `json:"lots"`
}

type StockFilter struct {
	AccountID *string `json:"account_id,omitempty"`
	DateFrom  *string `json:"date_from,omitempty"`
	DateTo    *string `json:"date_to,omitempty"`
}

type StockEquityPoint struct {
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
	Month     string   `json:"month"`
	ReturnPct *Decimal `json:"return_pct"`
}

type StockAttribution struct {
	StartValue   *Decimal `json:"start_value"`
	EndValue     *Decimal `json:"end_value"`
	NetDeposits  Decimal  `json:"net_deposits"`
	CapitalGains *Decimal `json:"capital_gains"`
	NetDividends Decimal  `json:"net_dividends"`
	Fees         Decimal  `json:"fees"`
	Taxes        Decimal  `json:"taxes"`
	Interest     Decimal  `json:"interest"`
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
}

// StockPerformance: TWR, IRR, and monthly returns are percentages, not 0–1 fractions.
type StockPerformance struct {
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
