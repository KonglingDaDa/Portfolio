package contracts

type WorkbookKind string

const (
	WorkbookKindLive  WorkbookKind = "LIVE"
	WorkbookKindSim   WorkbookKind = "SIM"
	WorkbookKindDrill WorkbookKind = "DRILL"
)

type DisciplineStatus string

const (
	DisciplineStatusDisabled DisciplineStatus = "DISABLED"
	DisciplineStatusOk       DisciplineStatus = "OK"
	DisciplineStatusWarning  DisciplineStatus = "WARNING"
	DisciplineStatusBreached DisciplineStatus = "BREACHED"
)

type WorkbookInput struct {
	Name           string       `json:"name"`
	Kind           WorkbookKind `json:"kind"`
	IncludeInStats bool         `json:"include_in_stats"`
	SortOrder      int          `json:"sort_order"`
	IsArchived     bool         `json:"is_archived"`
}

type Workbook struct {
	WorkbookInput
	ID        string    `json:"id"`
	CreatedAt Timestamp `json:"created_at"`
}

type MarketPhase struct {
	Title              string   `json:"title"`
	StartTime          *string  `json:"start_time,omitempty"`
	EndTime            *string  `json:"end_time,omitempty"`
	FirstBar           *int     `json:"first_bar,omitempty"`
	LastBar            *int     `json:"last_bar,omitempty"`
	Narrative          string   `json:"narrative"`
	Bias               *string  `json:"bias,omitempty"`
	MeasuredMoveTarget *Decimal `json:"measured_move_target,omitempty"`
}

type DailyOverview struct {
	DailyGrade       Grade             `json:"daily_grade"`
	GradeComment     string            `json:"grade_comment"`
	ExecutiveSummary string            `json:"executive_summary"`
	EdgeNote         string            `json:"edge_note"`
	DangerNote       string            `json:"danger_note"`
	MarketPhases     List[MarketPhase] `json:"market_phases"`
}

type ReferenceReview struct {
	MyChartAttachmentID   *string `json:"my_chart_attachment_id"`
	RefChartAttachmentID  *string `json:"ref_chart_attachment_id"`
	RefSourceTitle        string  `json:"ref_source_title"`
	RefSourceURL          string  `json:"ref_source_url"`
	RefEnglishText        string  `json:"ref_english_text"`
	RefChineseTranslation string  `json:"ref_chinese_translation"`
}

type ExecutionNote struct {
	Category string  `json:"category"`
	Comment  string  `json:"comment"`
	TradeID  *string `json:"trade_id,omitempty"`
}

type DailyExecution struct {
	Notes List[ExecutionNote] `json:"notes"`
}

type RedLineResult struct {
	Key       RedLineKey       `json:"key"`
	Threshold Decimal          `json:"threshold"`
	Actual    Decimal          `json:"actual"`
	RatioPct  *Decimal         `json:"ratio_pct"`
	Status    DisciplineStatus `json:"status"`
	TradeIDs  List[string]     `json:"trade_i_ds"`
}

type MistakeRecurrenceDay struct {
	TradingDay string `json:"trading_day"`
	TradeCount int    `json:"trade_count"`
}

type MistakeRecurrence struct {
	Tag             string                     `json:"tag"`
	Days            List[MistakeRecurrenceDay] `json:"days"`
	DaysWithMistake int                        `json:"days_with_mistake"`
}

type DailyDiscipline struct {
	SuggestedGrade     Grade                   `json:"suggested_grade"`
	ComplianceRate     *Decimal                `json:"compliance_rate"`
	RedLines           List[RedLineResult]     `json:"red_lines"`
	MistakeRecurrences List[MistakeRecurrence] `json:"mistake_recurrences"`
}

type Lesson struct {
	Title   string  `json:"title"`
	Action  string  `json:"action"`
	TradeID *string `json:"trade_id,omitempty"`
}

type ReviewItem struct {
	Title   string  `json:"title"`
	Detail  string  `json:"detail"`
	TradeID *string `json:"trade_id,omitempty"`
}

type ReflectionPrompt struct {
	Question string  `json:"question"`
	Evidence string  `json:"evidence"`
	TradeID  *string `json:"trade_id,omitempty"`
	Facet    *string `json:"facet,omitempty"`
}

type AIProvenanceEntry struct {
	Origin      string `json:"origin"`
	RunID       string `json:"run_id"`
	ContentHash string `json:"content_hash"`
	Accepted    bool   `json:"accepted"`
}

type MacroEvent struct {
	Date     string `json:"date"`
	TimeET   string `json:"time_et"`
	Category string `json:"category"`
	Title    string `json:"title"`
	Impact   string `json:"impact"`
	Source   string `json:"source"`
}

type AIRunSummary struct {
	ID            string               `json:"id"`
	Scope         string               `json:"scope"`
	Model         string               `json:"model"`
	PromptVersion string               `json:"prompt_version"`
	EvidenceHash  string               `json:"evidence_hash"`
	ZenRedacted   bool                 `json:"zen_redacted"`
	Stale         bool                 `json:"stale"`
	CreatedAt     Timestamp            `json:"created_at"`
	Output        *DiagnoseDayResponse `json:"output"`
}

type DailyConclusion struct {
	WorkedItems       List[ReviewItem]       `json:"worked_items"`
	DidntItems        List[ReviewItem]       `json:"didnt_items"`
	ReflectionPrompts List[ReflectionPrompt] `json:"reflection_prompts"`
	WhatWorked        List[string]           `json:"what_worked"`
	WhatDidnt         List[string]           `json:"what_didnt"`
	Lessons           List[Lesson]           `json:"lessons"`
	LinkedPatternIDs  List[string]           `json:"linked_pattern_i_ds"`
}

type DailyScratchpad struct {
	Markdown string `json:"markdown"`
}

type DailyReviewInput struct {
	ExpectedRevision *int                         `json:"expected_revision,omitempty"`
	AIProvenance     map[string]AIProvenanceEntry `json:"ai_provenance,omitempty"`
	Overview         DailyOverview                `json:"overview"`
	Reference        ReferenceReview              `json:"reference"`
	Execution        DailyExecution               `json:"execution"`
	Conclusion       DailyConclusion              `json:"conclusion"`
	Scratchpad       DailyScratchpad              `json:"scratchpad"`
}

type DayPerformance struct {
	DeepestNetLoss Decimal       `json:"deepest_net_loss"`
	NetPnL         Decimal       `json:"net_pnl"`
	RealizedR      *Decimal      `json:"realized_r"`
	TradeCount     int           `json:"trade_count"`
	WinRate        *Decimal      `json:"win_rate"`
	BestTradeID    *string       `json:"best_trade_id"`
	PnLSequence    List[Decimal] `json:"pnl_sequence"`
}

type GradeDistribution struct {
	A    int `json:"a"`
	B    int `json:"b"`
	C    int `json:"c"`
	F    int `json:"f"`
	None int `json:"none"`
}

// DailyReview: The six sections are Overview, Reference (with Trades), Execution, Discipline, Conclusion, and Scratchpad. Discipline and performance are computed, never written via DailyReviewInput.
type DailyReview struct {
	DailyReviewInput
	Revision        int                          `json:"revision"`
	AIProvenance    map[string]AIProvenanceEntry `json:"ai_provenance"`
	MacroEvents     List[MacroEvent]             `json:"macro_events"`
	LatestAIRun     *AIRunSummary                `json:"latest_ai_run"`
	WorkbookID      string                       `json:"workbook_id"`
	TradingDay      string                       `json:"trading_day"`
	HasReview       bool                         `json:"has_review"`
	UpdatedAt       *Timestamp                   `json:"updated_at"`
	Performance     DayPerformance               `json:"performance"`
	Trades          List[TradeDetail]            `json:"trades"`
	Discipline      DailyDiscipline              `json:"discipline"`
	ExecutionGrades GradeDistribution            `json:"execution_grades"`
	PatternCards    List[PatternCard]            `json:"pattern_cards"`
}

type ExportFormat string

const (
	ExportFormatMarkdown ExportFormat = "MARKDOWN"
	ExportFormatNotion   ExportFormat = "NOTION"
)

type ExportScope string

const (
	ExportScopeWorkbook ExportScope = "WORKBOOK"
	ExportScopeDay      ExportScope = "DAY"
	ExportScopeTrade    ExportScope = "TRADE"
	ExportScopeTrades   ExportScope = "TRADES"
)

type ExportRequest struct {
	Format     ExportFormat `json:"format"`
	Scope      ExportScope  `json:"scope"`
	WorkbookID string       `json:"workbook_id"`
	TradingDay *string      `json:"trading_day,omitempty"`
	TradeID    *string      `json:"trade_id,omitempty"`
	TradeIDs   []string     `json:"trade_ids,omitempty"`
}
