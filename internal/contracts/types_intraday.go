package contracts

type Direction string

const (
	DirectionLong  Direction = "LONG"
	DirectionShort Direction = "SHORT"
)

type TradeStyle string

const (
	TradeStyleSwing TradeStyle = "SWING"
	TradeStyleScalp TradeStyle = "SCALP"
)

type ExecutionAction string

const (
	ExecutionActionBuy  ExecutionAction = "BUY"
	ExecutionActionSell ExecutionAction = "SELL"
)

type TradeMode string

const (
	TradeModeQuick      TradeMode = "QUICK"
	TradeModeExecutions TradeMode = "EXECUTIONS"
)

type PlanAdherence string

const (
	PlanAdherenceOnPlan  PlanAdherence = "ON_PLAN"
	PlanAdherencePartial PlanAdherence = "PARTIAL"
	PlanAdherenceOffPlan PlanAdherence = "OFF_PLAN"
	PlanAdherenceUnrated PlanAdherence = "UNRATED"
)

type Grade string

const (
	GradeA    Grade = "A"
	GradeB    Grade = "B"
	GradeC    Grade = "C"
	GradeF    Grade = "F"
	GradeNone Grade = "NONE"
)

type CloseOutcome string

const (
	CloseOutcomeUnset       CloseOutcome = ""
	CloseOutcomeTakeProfit  CloseOutcome = "TAKE_PROFIT"
	CloseOutcomeTrailProfit CloseOutcome = "TRAIL_PROFIT"
	CloseOutcomeTrailLoss   CloseOutcome = "TRAIL_LOSS"
	CloseOutcomeStopLoss    CloseOutcome = "STOP_LOSS"
	CloseOutcomeBreakeven   CloseOutcome = "BREAKEVEN"
)

type ImportDomain string

const (
	ImportDomainIntraday ImportDomain = "INTRADAY"
	ImportDomainStock    ImportDomain = "STOCK"
)

type CSVSourceFormat string

const (
	CSVSourceFormatIbkr        CSVSourceFormat = "IBKR"
	CSVSourceFormatTradingview CSVSourceFormat = "TRADINGVIEW"
	CSVSourceFormatTradovate   CSVSourceFormat = "TRADOVATE"
	CSVSourceFormatNinjatrader CSVSourceFormat = "NINJATRADER"
	CSVSourceFormatCustom      CSVSourceFormat = "CUSTOM"
)

type ExecutionLeg struct {
	ExecutedAt Timestamp       `json:"executed_at"`
	Action     ExecutionAction `json:"action"`
	Qty        Decimal         `json:"qty"`
	Price      Decimal         `json:"price"`
	Fee        *Decimal        `json:"fee,omitempty"`
	LegNote    *string         `json:"leg_note,omitempty"`
}

type TradeExecution struct {
	ID         string          `json:"id"`
	TradeID    string          `json:"trade_id"`
	ExecutedAt Timestamp       `json:"executed_at"`
	Action     ExecutionAction `json:"action"`
	Qty        Decimal         `json:"qty"`
	Price      Decimal         `json:"price"`
	Fee        Decimal         `json:"fee"`
	LegNote    string          `json:"leg_note"`
	SortOrder  int             `json:"sort_order"`
}

type TradeAttachmentCategory string

const (
	AttachmentCategoryHTF    TradeAttachmentCategory = "HTF"
	AttachmentCategory5M     TradeAttachmentCategory = "5M"
	AttachmentCategory1M     TradeAttachmentCategory = "1M"
	AttachmentCategoryEntry  TradeAttachmentCategory = "ENTRY"
	AttachmentCategoryExit   TradeAttachmentCategory = "EXIT"
	AttachmentCategoryReview TradeAttachmentCategory = "REVIEW"
	AttachmentCategoryOther  TradeAttachmentCategory = "OTHER"
)

type TradeAttachmentInput struct {
	AttachmentID string                   `json:"attachment_id"`
	Category     *TradeAttachmentCategory `json:"category,omitempty"`
	Caption      *string                  `json:"caption,omitempty"`
	SortOrder    *int                     `json:"sort_order,omitempty"`
}

type TradeAttachment struct {
	AttachmentID string                  `json:"attachment_id"`
	Category     TradeAttachmentCategory `json:"category"`
	Caption      string                  `json:"caption"`
	SortOrder    int                     `json:"sort_order"`
	Filename     string                  `json:"filename"`
	MimeType     string                  `json:"mime_type"`
	SizeBytes    int64                   `json:"size_bytes"`
	URL          string                  `json:"url"`
}

// TradeInput records either a quick entry or ordered execution legs.
// QUICK requires OpenedAt, Direction, and NetPnL; EXECUTIONS derives them
// from the legs. InitialStopPrice and manual RealizedR are separate R modes.
type TradeInput struct {
	ExpectedRevision       *int           `json:"expected_revision,omitempty"`
	LessonSummaryMD        *string        `json:"lesson_summary_md,omitempty"`
	SignalBarQuality       *string        `json:"signal_bar_quality,omitempty"`
	EntryOrderType         *string        `json:"entry_order_type,omitempty"`
	OpenType               *string        `json:"open_type,omitempty"`
	RefAligned             *int           `json:"ref_aligned,omitempty"`
	Mode                   TradeMode      `json:"mode"`
	WorkbookID             string         `json:"workbook_id"`
	Symbol                 string         `json:"symbol"`
	RawSymbol              *string        `json:"raw_symbol,omitempty"`
	TradingDay             *string        `json:"trading_day,omitempty"`
	OpenedAt               *Timestamp     `json:"opened_at,omitempty"`
	ClosedAt               *Timestamp     `json:"closed_at,omitempty"`
	Direction              *Direction     `json:"direction,omitempty"`
	TradeStyle             TradeStyle     `json:"trade_style"`
	TotalQty               *Decimal       `json:"total_qty,omitempty"`
	AvgEntryPrice          *Decimal       `json:"avg_entry_price,omitempty"`
	AvgExitPrice           *Decimal       `json:"avg_exit_price,omitempty"`
	InitialStopPrice       *Decimal       `json:"initial_stop_price,omitempty"`
	TargetPrice            *Decimal       `json:"target_price,omitempty"`
	TotalFees              *Decimal       `json:"total_fees,omitempty"`
	NetPnL                 *Decimal       `json:"net_pnl,omitempty"`
	RealizedR              *Decimal       `json:"realized_r,omitempty"`
	IsManualR              *bool          `json:"is_manual_r,omitempty"`
	ExecutionLegs          []ExecutionLeg `json:"execution_legs,omitempty"`
	MAEPrice               *Decimal       `json:"mae_price,omitempty"`
	MFEPrice               *Decimal       `json:"mfe_price,omitempty"`
	MarketCycle            *string        `json:"market_cycle,omitempty"`
	AlwaysIn               *string        `json:"always_in,omitempty"`
	SetupTags              []string       `json:"setup_tags,omitempty"`
	MistakeTags            []string       `json:"mistake_tags,omitempty"`
	PlanAdherence          *PlanAdherence `json:"plan_adherence,omitempty"`
	Grade                  *Grade         `json:"grade,omitempty"`
	CloseOutcome           *CloseOutcome  `json:"close_outcome,omitempty"`
	NotesMD                *string        `json:"notes_md,omitempty"`
	ScreenshotAttachmentID *string        `json:"screenshot_attachment_id,omitempty"`
	// Attachments takes precedence over the legacy screenshot. An empty array clears the gallery.
	Attachments *[]TradeAttachmentInput `json:"attachments,omitempty"`
}

// TradeReviewPatch only changes review attributes; execution legs and attachments
// are intentionally absent. ExpectedRevision guards against concurrent edits.
type TradeReviewPatch struct {
	ExpectedRevision *int           `json:"expected_revision,omitempty"`
	TradeStyle       *TradeStyle    `json:"trade_style,omitempty"`
	MarketCycle      *string        `json:"market_cycle,omitempty"`
	AlwaysIn         *string        `json:"always_in,omitempty"`
	SetupTags        *[]string      `json:"setup_tags,omitempty"`
	MistakeTags      *[]string      `json:"mistake_tags,omitempty"`
	PlanAdherence    *PlanAdherence `json:"plan_adherence,omitempty"`
	Grade            *Grade         `json:"grade,omitempty"`
	CloseOutcome     *CloseOutcome  `json:"close_outcome,omitempty"`
	NotesMD          *string        `json:"notes_md,omitempty"`
	LessonSummaryMD  *string        `json:"lesson_summary_md,omitempty"`
	SignalBarQuality *string        `json:"signal_bar_quality,omitempty"`
	EntryOrderType   *string        `json:"entry_order_type,omitempty"`
	OpenType         *string        `json:"open_type,omitempty"`
	RefAligned       *int           `json:"ref_aligned,omitempty"`
}

type Trade struct {
	Revision               int           `json:"revision"`
	LessonSummaryMD        string        `json:"lesson_summary_md"`
	SignalBarQuality       string        `json:"signal_bar_quality"`
	EntryOrderType         string        `json:"entry_order_type"`
	OpenType               string        `json:"open_type"`
	RefAligned             int           `json:"ref_aligned"`
	IsKeyTrade             bool          `json:"is_key_trade"`
	KeyTradeReasons        List[string]  `json:"key_trade_reasons"`
	ID                     string        `json:"id"`
	WorkbookID             string        `json:"workbook_id"`
	Symbol                 string        `json:"symbol"`
	RawSymbol              string        `json:"raw_symbol"`
	TradingDay             string        `json:"trading_day"`
	OpenedAt               Timestamp     `json:"opened_at"`
	ClosedAt               *Timestamp    `json:"closed_at"`
	Weekday                int           `json:"weekday"`
	Direction              Direction     `json:"direction"`
	TradeStyle             TradeStyle    `json:"trade_style"`
	TotalQty               *Decimal      `json:"total_qty"`
	AvgEntryPrice          *Decimal      `json:"avg_entry_price"`
	AvgExitPrice           *Decimal      `json:"avg_exit_price"`
	InitialStopPrice       *Decimal      `json:"initial_stop_price"`
	TargetPrice            *Decimal      `json:"target_price"`
	MultiplierSnapshot     Decimal       `json:"multiplier_snapshot"`
	GrossPnL               *Decimal      `json:"gross_pnl"`
	TotalFees              Decimal       `json:"total_fees"`
	NetPnL                 Decimal       `json:"net_pnl"`
	InitialRisk1R          *Decimal      `json:"initial_risk_1r"`
	PlannedR               *Decimal      `json:"planned_r"`
	RealizedR              *Decimal      `json:"realized_r"`
	IsManualR              bool          `json:"is_manual_r"`
	MAEPrice               *Decimal      `json:"mae_price"`
	MFEPrice               *Decimal      `json:"mfe_price"`
	MAER                   *Decimal      `json:"mae_r"`
	MFER                   *Decimal      `json:"mfe_r"`
	MarketCycle            string        `json:"market_cycle"`
	AlwaysIn               string        `json:"always_in"`
	SetupTags              List[string]  `json:"setup_tags"`
	MistakeTags            List[string]  `json:"mistake_tags"`
	PlanAdherence          PlanAdherence `json:"plan_adherence"`
	Grade                  Grade         `json:"grade"`
	CloseOutcome           CloseOutcome  `json:"close_outcome"`
	NotesMD                string        `json:"notes_md"`
	ScreenshotAttachmentID *string       `json:"screenshot_attachment_id"`
	AttachmentCount        int           `json:"attachment_count"`
	ImportBatchID          *string       `json:"import_batch_id"`
}

type TradeDetail struct {
	Trade
	Executions  List[TradeExecution]  `json:"executions"`
	Attachments List[TradeAttachment] `json:"attachments"`
}

type TradeSaveResult struct {
	Trades List[TradeDetail] `json:"trades"`
}

type HistoryFilter struct {
	TradeID       *string        `json:"trade_id,omitempty"`
	MarketCycle   *string        `json:"market_cycle,omitempty"`
	Session       *string        `json:"session,omitempty"`
	Weekday       *int           `json:"weekday,omitempty"`
	HoldDuration  *string        `json:"hold_duration,omitempty"`
	Tilt          *string        `json:"tilt,omitempty"`
	Excursion     *string        `json:"excursion,omitempty"`
	StatsOnly     *bool          `json:"stats_only,omitempty"`
	MissingR      *bool          `json:"missing_r,omitempty"`
	WorkbookID    *string        `json:"workbook_id,omitempty"`
	DateFrom      *string        `json:"date_from,omitempty"`
	DateTo        *string        `json:"date_to,omitempty"`
	Symbol        *string        `json:"symbol,omitempty"`
	Direction     *Direction     `json:"direction,omitempty"`
	TradeStyle    *TradeStyle    `json:"trade_style,omitempty"`
	Grade         *Grade         `json:"grade,omitempty"`
	PlanAdherence *PlanAdherence `json:"plan_adherence,omitempty"`
	CloseOutcome  *string        `json:"close_outcome,omitempty"`
	SetupTag      *string        `json:"setup_tag,omitempty"`
	MistakeTag    *string        `json:"mistake_tag,omitempty"`
	Query         *string        `json:"q,omitempty"`
	Sort          *string        `json:"sort,omitempty"`
	ImportBatchID *string        `json:"import_batch_id,omitempty"`
	Limit         *int           `json:"limit,omitempty"`
	Offset        *int           `json:"offset,omitempty"`
}

type HistorySummary struct {
	NetPnL          Decimal  `json:"net_pnl"`
	RealizedR       *Decimal `json:"realized_r"`
	TradeCount      int      `json:"trade_count"`
	ValidRCount     int      `json:"valid_r_count"`
	Wins            int      `json:"wins"`
	Losses          int      `json:"losses"`
	BreakEven       int      `json:"break_even"`
	MissingRCount   int      `json:"missing_r_count"`
	ScreenshotCount int      `json:"screenshot_count"`
}

type HistoryResult struct {
	Trades         List[Trade]     `json:"trades"`
	Total          int             `json:"total"`
	Summary        *DayPerformance `json:"summary,omitempty"`
	HistorySummary *HistorySummary `json:"history_summary,omitempty"`
}

type ImportBatch struct {
	ID            string       `json:"id"`
	Domain        ImportDomain `json:"domain"`
	ScopeID       string       `json:"scope_id"`
	SourceFormat  string       `json:"source_format"`
	Filename      string       `json:"filename"`
	RowCount      int          `json:"row_count"`
	ContentSHA256 *string      `json:"content_sha256"`
	CreatedAt     Timestamp    `json:"created_at"`
}

type CSVImportInput struct {
	WorkbookID    string            `json:"workbook_id"`
	Filename      string            `json:"filename"`
	CSV           string            `json:"csv"`
	SourceFormat  CSVSourceFormat   `json:"source_format"`
	ColumnMapping map[string]string `json:"column_mapping,omitempty"`
	DateTimeZone  *string           `json:"date_time_zone,omitempty"`
}

type CSVImportIssue struct {
	Row     int    `json:"row"`
	Field   string `json:"field"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type CSVImportPreview struct {
	RowCount int                  `json:"row_count"`
	Trades   List[TradeDetail]    `json:"trades"`
	Issues   List[CSVImportIssue] `json:"issues"`
}

type CSVImportCommitRequest struct {
	CSVImportInput
}

type CSVImportCommit struct {
	Batch      ImportBatch `json:"batch"`
	TradeCount int         `json:"trade_count"`
	Duplicate  bool        `json:"duplicate"`
}

type CSVImportRollback struct {
	BatchID           string `json:"batch_id"`
	DeletedTrades     int    `json:"deleted_trades"`
	DeletedExecutions int    `json:"deleted_executions"`
}
