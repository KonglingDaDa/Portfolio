package contracts

type AgentDataSource string

const (
	AgentDataSourcePublic AgentDataSource = "PUBLIC"
	AgentDataSourceLocal  AgentDataSource = "LOCAL"
)

type AgentStance string

const (
	AgentStanceConservative AgentStance = "CONSERVATIVE"
	AgentStanceBalanced     AgentStance = "BALANCED"
	AgentStanceAggressive   AgentStance = "AGGRESSIVE"
	AgentStanceExtreme      AgentStance = "EXTREME"
)

type AgentSubmitMode string

const (
	AgentSubmitModeAuto        AgentSubmitMode = "AUTO"
	AgentSubmitModeFull        AgentSubmitMode = "FULL"
	AgentSubmitModeIncremental AgentSubmitMode = "INCREMENTAL"
)

type AgentRunState string

const (
	AgentRunStatePending       AgentRunState = "PENDING"
	AgentRunStateStage1Running AgentRunState = "STAGE1_RUNNING"
	AgentRunStateRouting       AgentRunState = "ROUTING"
	AgentRunStateStage2Running AgentRunState = "STAGE2_RUNNING"
	AgentRunStateDone          AgentRunState = "DONE"
	AgentRunStateError         AgentRunState = "ERROR"
	AgentRunStateCancelled     AgentRunState = "CANCELLED"
)

type AgentMarketState string

const (
	AgentMarketStateStrongTrend     AgentMarketState = "strong_trend"
	AgentMarketStateTightChannel    AgentMarketState = "tight_channel"
	AgentMarketStateNormalChannel   AgentMarketState = "normal_channel"
	AgentMarketStateBroadChannel    AgentMarketState = "broad_channel"
	AgentMarketStateTrendingRange   AgentMarketState = "trending_range"
	AgentMarketStateTradingRange    AgentMarketState = "trading_range"
	AgentMarketStateTightCongestion AgentMarketState = "tight_congestion"
	AgentMarketStateHighVolSpike    AgentMarketState = "high_vol_spike"
	AgentMarketStateUnknown         AgentMarketState = "unknown"
)

type AgentDirection string

const (
	AgentDirectionBullish AgentDirection = "bullish"
	AgentDirectionBearish AgentDirection = "bearish"
	AgentDirectionNeutral AgentDirection = "neutral"
)

type AgentMarketPhase string

const (
	AgentMarketPhaseStable        AgentMarketPhase = "stable"
	AgentMarketPhaseTransitioning AgentMarketPhase = "transitioning"
)

type AgentGateResult string

const (
	AgentGateResultProceed AgentGateResult = "proceed"
	AgentGateResultWait    AgentGateResult = "wait"
)

type AgentOrderType string

const (
	AgentOrderTypeLimit   AgentOrderType = "LIMIT"
	AgentOrderTypeStop    AgentOrderType = "STOP"
	AgentOrderTypeMarket  AgentOrderType = "MARKET"
	AgentOrderTypeNoOrder AgentOrderType = "NO_ORDER"
)

type AgentTerminalOutcome string

const (
	AgentTerminalOutcomeTrade  AgentTerminalOutcome = "trade"
	AgentTerminalOutcomeWait   AgentTerminalOutcome = "wait"
	AgentTerminalOutcomeReject AgentTerminalOutcome = "reject"
)

type AgentTracePhase string

const (
	AgentTracePhaseGate     AgentTracePhase = "GATE"
	AgentTracePhaseStrategy AgentTracePhase = "STRATEGY"
)

type AgentTraceAnswer string

const (
	AgentTraceAnswerYes     AgentTraceAnswer = "是"
	AgentTraceAnswerNo      AgentTraceAnswer = "否"
	AgentTraceAnswerNeutral AgentTraceAnswer = "中性"
	AgentTraceAnswerWait    AgentTraceAnswer = "等待"
	AgentTraceAnswerNA      AgentTraceAnswer = "不适用"
)

type AgentStreamEventKind string

const (
	AgentStreamEventStage        AgentStreamEventKind = "STAGE"
	AgentStreamEventThinking     AgentStreamEventKind = "THINKING"
	AgentStreamEventContent      AgentStreamEventKind = "CONTENT"
	AgentStreamEventStage1Done   AgentStreamEventKind = "STAGE1_DONE"
	AgentStreamEventRoutingDone  AgentStreamEventKind = "ROUTING_DONE"
	AgentStreamEventShortCircuit AgentStreamEventKind = "SHORT_CIRCUIT"
	AgentStreamEventStage2Done   AgentStreamEventKind = "STAGE2_DONE"
	AgentStreamEventDone         AgentStreamEventKind = "DONE"
	AgentStreamEventError        AgentStreamEventKind = "ERROR"
)

// AgentSnapshotBar keeps chronological OpenTime order; Seq=1 is newest closed bar, Seq=0 is forming bar.
type AgentSnapshotBar struct {
	KlineBar
	Seq    int  `json:"seq"`
	Closed bool `json:"closed"`
}

type AgentBarGeometry struct {
	Seq              int      `json:"seq"`
	OpenTime         int64    `json:"open_time"`
	BarType          string   `json:"bar_type"`
	BodyRatio        Decimal  `json:"body_ratio"`
	UpperWickRatio   Decimal  `json:"upper_wick_ratio"`
	LowerWickRatio   Decimal  `json:"lower_wick_ratio"`
	ClosePosition    Decimal  `json:"close_position"`
	RangeATRRatio    *Decimal `json:"range_atr_ratio"`
	EMARelation      string   `json:"ema_relation"`
	GapBar           string   `json:"gap_bar"`
	EMAGapCount      int      `json:"ema_gap_count"`
	OverlapPrevRatio *Decimal `json:"overlap_prev_ratio"`
	InsideSeq        string   `json:"inside_seq"`
	IOIPattern       bool     `json:"ioi_pattern"`
	BreakoutPrev     string   `json:"breakout_prev"`
	FollowThrough    string   `json:"follow_through"`
	VolumeState      string   `json:"volume_state"`
}

type AgentWindowFeatures struct {
	ClosedBarCount    int           `json:"closed_bar_count"`
	LatestATR14       *Decimal      `json:"latest_atr14"`
	LatestEMA20       *Decimal      `json:"latest_ema20"`
	RangeHigh         *Decimal      `json:"range_high"`
	RangeLow          *Decimal      `json:"range_low"`
	RangeWidthATR     *Decimal      `json:"range_width_atr"`
	PricePosition     *Decimal      `json:"price_position"`
	Zone              string        `json:"zone"`
	OverlapMean10     *Decimal      `json:"overlap_mean_10"`
	CongestionScore   *Decimal      `json:"congestion_score"`
	SwingStructure    string        `json:"swing_structure"`
	Supports          List[Decimal] `json:"supports"`
	Resistances       List[Decimal] `json:"resistances"`
	BreakoutQuality   string        `json:"breakout_quality"`
	MeasuredMoveUp    *Decimal      `json:"measured_move_up"`
	MeasuredMoveDown  *Decimal      `json:"measured_move_down"`
	LegProjectionUp   *Decimal      `json:"leg_projection_up"`
	LegProjectionDown *Decimal      `json:"leg_projection_down"`
	PullbackAttempts  int           `json:"pullback_attempts"`
	PullbackDepthATR  *Decimal      `json:"pullback_depth_atr"`
	PullbackBars      int           `json:"pullback_bars"`
}

type AgentBarSummaryItem struct {
	Bar           string `json:"bar"`
	Role          string `json:"role"`
	BarType       string `json:"bar_type"`
	ContextEffect string `json:"context_effect"`
	FollowThrough string `json:"follow_through"`
	Reason        string `json:"reason"`
}

type AgentTraceNode struct {
	NodeID   string           `json:"node_id"`
	Phase    AgentTracePhase  `json:"phase"`
	Title    string           `json:"title"`
	Question string           `json:"question"`
	Answer   AgentTraceAnswer `json:"answer"`
	Passed   bool             `json:"passed"`
	Reason   string           `json:"reason"`
	BarRange string           `json:"bar_range"`
	BarFrom  *int             `json:"bar_from"`
	BarTo    *int             `json:"bar_to"`
	AltLabel string           `json:"alt_label"`
}

type AgentIncrementalDelta struct {
	AnchorOpenTime int64        `json:"anchor_open_time"`
	NewClosedBars  int          `json:"new_closed_bars"`
	NewBarRefs     List[string] `json:"new_bar_refs"`
	ChangedFields  List[string] `json:"changed_fields"`
	Summary        string       `json:"summary"`
}

type AgentStage1Diagnosis struct {
	MarketState         AgentMarketState          `json:"market_state"`
	Direction           AgentDirection            `json:"direction"`
	DiagnosisConfidence int                       `json:"diagnosis_confidence"`
	MarketPhase         AgentMarketPhase          `json:"market_phase"`
	TransitionRisk      string                    `json:"transition_risk"`
	DetectedPatterns    List[string]              `json:"detected_patterns"`
	KeySignals          List[string]              `json:"key_signals"`
	ContextSummary      string                    `json:"context_summary"`
	SupportLevels       List[Decimal]             `json:"support_levels"`
	ResistanceLevels    List[Decimal]             `json:"resistance_levels"`
	BarByBarSummary     List[AgentBarSummaryItem] `json:"bar_by_bar_summary"`
	GateTrace           List[AgentTraceNode]      `json:"gate_trace"`
	GateResult          AgentGateResult           `json:"gate_result"`
	RiskWarning         string                    `json:"risk_warning"`
	IncrementalDelta    *AgentIncrementalDelta    `json:"incremental_delta"`
}

type AgentDecisionPlan struct {
	OrderType             AgentOrderType `json:"order_type"`
	OrderDirection        *Direction     `json:"order_direction"`
	EntryPrice            *Decimal       `json:"entry_price"`
	StopLossPrice         *Decimal       `json:"stop_loss_price"`
	TakeProfitPrice       *Decimal       `json:"take_profit_price"`
	TakeProfitPrice2      *Decimal       `json:"take_profit_price_2"`
	RiskRewardRatio       *Decimal       `json:"risk_reward_ratio"`
	PlannedRR2            *Decimal       `json:"planned_rr_2"`
	EntryBasisBar         string         `json:"entry_basis_bar"`
	EntryRule             string         `json:"entry_rule"`
	DiagnosisConfidence   int            `json:"diagnosis_confidence"`
	TradeConfidence       int            `json:"trade_confidence"`
	EstimatedWinRate      *int           `json:"estimated_win_rate"`
	Reasoning             string         `json:"reasoning"`
	KeyFactors            List[string]   `json:"key_factors"`
	WatchPoints           List[string]   `json:"watch_points"`
	RiskAssessment        string         `json:"risk_assessment"`
	InvalidationCondition string         `json:"invalidation_condition"`
	OverlayCarried        bool           `json:"overlay_carried"`
}

type AgentTerminalVerdict struct {
	NodeID  string               `json:"node_id"`
	Outcome AgentTerminalOutcome `json:"outcome"`
	Label   string               `json:"label"`
}

type AgentProbabilityItem struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Pct   int    `json:"pct"`
}

type AgentForecastBlock struct {
	Direction     *AgentDirection            `json:"direction"`
	TopState      *AgentMarketState          `json:"top_state"`
	Unpredictable bool                       `json:"unpredictable"`
	Probabilities List[AgentProbabilityItem] `json:"probabilities"`
	Reasoning     string                     `json:"reasoning"`
}

type AgentStage2Decision struct {
	GateShortCircuited bool                 `json:"gate_short_circuited"`
	Decision           AgentDecisionPlan    `json:"decision"`
	DecisionTrace      List[AgentTraceNode] `json:"decision_trace"`
	Terminal           AgentTerminalVerdict `json:"terminal"`
	NextBarForecast    *AgentForecastBlock  `json:"next_bar_forecast"`
	NextStateForecast  *AgentForecastBlock  `json:"next_state_forecast"`
}

type AgentContextItem struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Title   string `json:"title"`
	Excerpt string `json:"excerpt"`
}

type AgentExperienceCase struct {
	TradeID      string       `json:"trade_id"`
	TradingDay   string       `json:"trading_day"`
	Symbol       string       `json:"symbol"`
	Direction    Direction    `json:"direction"`
	MarketCycle  string       `json:"market_cycle"`
	CloseOutcome CloseOutcome `json:"close_outcome"`
	CaseType     string       `json:"case_type"`
	RealizedR    *Decimal     `json:"realized_r"`
	Summary      string       `json:"summary"`
}

type AgentMountedContext struct {
	PlaybookActive       bool                      `json:"playbook_active"`
	PlaybookName         string                    `json:"playbook_name"`
	PlaybookFocusExcerpt string                    `json:"playbook_focus_excerpt"`
	WorkbookID           *string                   `json:"workbook_id"`
	EvidenceMounted      bool                      `json:"evidence_mounted"`
	KnowledgeSnippets    List[AgentContextItem]    `json:"knowledge_snippets"`
	ExperienceCases      List[AgentExperienceCase] `json:"experience_cases"`
}

type AgentDebugStage struct {
	Stage          string `json:"stage"`
	SystemPrompt   string `json:"system_prompt"`
	UserPrompt     string `json:"user_prompt"`
	RawReasoning   string `json:"raw_reasoning"`
	RawResponse    string `json:"raw_response"`
	ValidationNote string `json:"validation_note"`
	RetryCount     int    `json:"retry_count"`
	DurationMs     int64  `json:"duration_ms"`
}

type AgentHTFStatus string

const (
	AgentHTFStatusReady   AgentHTFStatus = "READY"
	AgentHTFStatusMissing AgentHTFStatus = "MISSING"
)

type AgentHTFRole string

const (
	AgentHTFRoleTrend      AgentHTFRole = "TREND"
	AgentHTFRoleBackground AgentHTFRole = "BACKGROUND"
)

type AgentHTFSummary struct {
	Role                 AgentHTFRole   `json:"role"`
	Interval             KlineInterval  `json:"interval"`
	Status               AgentHTFStatus `json:"status"`
	ClosedBarCount       int            `json:"closed_bar_count"`
	LatestClosedOpenTime *int64         `json:"latest_closed_open_time,omitempty"`
	LatestClose          *Decimal       `json:"latest_close,omitempty"`
	LatestEMA20          *Decimal       `json:"latest_ema20,omitempty"`
	LatestATR14          *Decimal       `json:"latest_atr14,omitempty"`
	EMARelation          string         `json:"ema_relation,omitempty"`
	SwingStructure       string         `json:"swing_structure,omitempty"`
	Zone                 string         `json:"zone,omitempty"`
	CongestionScore      *Decimal       `json:"congestion_score,omitempty"`
	NearestSupport       *Decimal       `json:"nearest_support,omitempty"`
	NearestResistance    *Decimal       `json:"nearest_resistance,omitempty"`
	RecentSequence       string         `json:"recent_sequence,omitempty"`
	Note                 string         `json:"note,omitempty"`
}

type AgentFollowupTurn struct {
	ID                string    `json:"id"`
	RunID             string    `json:"run_id"`
	Turn              int       `json:"turn"`
	Question          string    `json:"question"`
	Reasoning         string    `json:"reasoning"`
	AnswerMD          string    `json:"answer_md"`
	RefreshedSnapshot bool      `json:"refreshed_snapshot"`
	NewClosedBars     int       `json:"new_closed_bars"`
	ZenRedacted       bool      `json:"zen_redacted"`
	CreatedAt         Timestamp `json:"created_at"`
}

type AgentRunSummary struct {
	ID                 string            `json:"id"`
	Symbol             string            `json:"symbol"`
	ProviderSymbol     string            `json:"provider_symbol"`
	Interval           KlineInterval     `json:"interval"`
	DataSource         AgentDataSource   `json:"data_source"`
	BarCount           int               `json:"bar_count"`
	Stance             AgentStance       `json:"stance"`
	SubmitMode         AgentSubmitMode   `json:"submit_mode"`
	BypassGate         bool              `json:"bypass_gate,omitempty"`
	BaseRunID          *string           `json:"base_run_id,omitempty"`
	WorkbookID         *string           `json:"workbook_id,omitempty"`
	RunGeneration      int               `json:"run_generation"`
	Stage2StartSeq     int64             `json:"stage2_start_seq,omitempty"`
	DataLagSeconds     int64             `json:"data_lag_seconds"`
	DataDelayed        bool              `json:"data_delayed"`
	IsIncremental      bool              `json:"is_incremental"`
	NewBarsCount       int               `json:"new_bars_count"`
	State              AgentRunState     `json:"state"`
	MarketState        *AgentMarketState `json:"market_state"`
	Direction          *AgentDirection   `json:"direction"`
	OrderType          *AgentOrderType   `json:"order_type"`
	OrderDirection     *Direction        `json:"order_direction"`
	TradeConfidence    *int              `json:"trade_confidence"`
	GateShortCircuited bool              `json:"gate_short_circuited"`
	ZenRedacted        bool              `json:"zen_redacted"`
	ErrorMessage       string            `json:"error_message"`
	CreatedAt          Timestamp         `json:"created_at"`
	UpdatedAt          Timestamp         `json:"updated_at"`
}

type AgentRunDetail struct {
	AgentRunSummary
	FetchNotice    string                  `json:"fetch_notice"`
	FormingBar     *AgentSnapshotBar       `json:"forming_bar"`
	Bars           List[AgentSnapshotBar]  `json:"bars"`
	EMA20          List[EmaPoint]          `json:"ema20"`
	BarGeometry    List[AgentBarGeometry]  `json:"bar_geometry"`
	WindowFeatures AgentWindowFeatures     `json:"window_features"`
	HTFContext     List[AgentHTFSummary]   `json:"htf_context"`
	Stage1         *AgentStage1Diagnosis   `json:"stage1"`
	Stage2         *AgentStage2Decision    `json:"stage2"`
	MountedContext AgentMountedContext     `json:"mounted_context"`
	DebugStages    List[AgentDebugStage]   `json:"debug_stages"`
	Stage1Thinking string                  `json:"stage1_thinking"`
	Stage1Content  string                  `json:"stage1_content"`
	Stage2Thinking string                  `json:"stage2_thinking"`
	Stage2Content  string                  `json:"stage2_content"`
	Followups      List[AgentFollowupTurn] `json:"followups"`
}

type AgentContextPreviewQuery struct {
	Symbol     string           `json:"symbol"`
	Interval   KlineInterval    `json:"interval"`
	DataSource *AgentDataSource `json:"data_source,omitempty"`
	BarCount   *int             `json:"bar_count,omitempty"`
	WorkbookID *string          `json:"workbook_id,omitempty"`
	Refresh    *bool            `json:"refresh,omitempty"`
}

type AgentContextPreview struct {
	Symbol               string                `json:"symbol"`
	ProviderSymbol       string                `json:"provider_symbol"`
	Interval             KlineInterval         `json:"interval"`
	ClosedBarCount       int                   `json:"closed_bar_count"`
	LatestClosedOpenTime *int64                `json:"latest_closed_open_time"`
	FormingBarOpenTime   *int64                `json:"forming_bar_open_time"`
	ServerNowMs          int64                 `json:"server_now_ms"`
	DataLagSeconds       int64                 `json:"data_lag_seconds"`
	DataDelayed          bool                  `json:"data_delayed"`
	HTFContext           List[AgentHTFSummary] `json:"htf_context"`
	IncrementalAvailable bool                  `json:"incremental_available"`
	BaseRunID            *string               `json:"base_run_id"`
	NewClosedBars        int                   `json:"new_closed_bars"`
	PlaybookActive       bool                  `json:"playbook_active"`
	PlaybookName         string                `json:"playbook_name"`
	MemoryEntryCount     int                   `json:"memory_entry_count"`
	MatchingCaseCount    int                   `json:"matching_case_count"`
	FetchNotice          string                `json:"fetch_notice"`
}

type AgentCreateRunRequest struct {
	Symbol     string          `json:"symbol"`
	Interval   KlineInterval   `json:"interval"`
	DataSource AgentDataSource `json:"data_source"`
	BarCount   int             `json:"bar_count"`
	Stance     AgentStance     `json:"stance"`
	SubmitMode AgentSubmitMode `json:"submit_mode"`
	BypassGate bool            `json:"bypass_gate,omitempty"`
	WorkbookID *string         `json:"workbook_id,omitempty"`
}

type AgentRunListQuery struct {
	Symbol   *string        `json:"symbol,omitempty"`
	Interval *KlineInterval `json:"interval,omitempty"`
	Limit    *int           `json:"limit,omitempty"`
}

type AgentChatRequest struct {
	Message         string `json:"message"`
	RefreshSnapshot *bool  `json:"refresh_snapshot,omitempty"`
}

type AgentCancelResponse struct {
	Cancelled bool   `json:"cancelled"`
	RunID     string `json:"run_id"`
}

type AgentStreamEvent struct {
	Seq        int64                `json:"seq"`
	RunID      string               `json:"run_id"`
	Stage      string               `json:"stage"`
	Kind       AgentStreamEventKind `json:"kind"`
	Delta      string               `json:"delta"`
	State      AgentRunState        `json:"state"`
	OccurredAt Timestamp            `json:"occurred_at"`
}
