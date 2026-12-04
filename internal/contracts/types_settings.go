package contracts

type AssetClass string

const (
	AssetClassFutures AssetClass = "FUTURES"
	AssetClassStock   AssetClass = "STOCK"
	AssetClassEtf     AssetClass = "ETF"
)

type Theme string

const (
	ThemeDark  Theme = "dark"
	ThemeLight Theme = "light"
)

type Unit string

const (
	UnitR   Unit = "R"
	UnitUSD Unit = "$"
)

type RedLineKey string

const (
	RedLineKeymaxdailyloss         RedLineKey = "max_daily_loss"
	RedLineKeymaxsingleloss        RedLineKey = "max_single_loss"
	RedLineKeymaxpositionqty       RedLineKey = "max_position_qty"
	RedLineKeymaxprofitdrawbackpct RedLineKey = "max_profit_drawback_pct"
	RedLineKeymaxconsecutivelosses RedLineKey = "max_consecutive_losses"
	RedLineKeymaxdailytrades       RedLineKey = "max_daily_trades"
)

type InstrumentInput struct {
	Symbol            string     `json:"symbol"`
	Name              string     `json:"name"`
	AssetClass        AssetClass `json:"asset_class"`
	RootSymbol        string     `json:"root_symbol"`
	Multiplier        Decimal    `json:"multiplier"`
	TickSize          Decimal    `json:"tick_size"`
	DefaultFeePerUnit Decimal    `json:"default_fee_per_unit"`
	Currency          string     `json:"currency"`
	IsActive          bool       `json:"is_active"`
}

type Instrument struct {
	InstrumentInput
	CreatedAt Timestamp `json:"created_at"`
}

type RedLineRule struct {
	Enabled   bool    `json:"enabled"`
	Threshold Decimal `json:"threshold"`
}

type RedLines struct {
	MaxDailyLoss         RedLineRule `json:"max_daily_loss"`
	MaxSingleLoss        RedLineRule `json:"max_single_loss"`
	MaxPositionQty       RedLineRule `json:"max_position_qty"`
	MaxProfitDrawbackPct RedLineRule `json:"max_profit_drawback_pct"`
	MaxConsecutiveLosses RedLineRule `json:"max_consecutive_losses"`
	MaxDailyTrades       RedLineRule `json:"max_daily_trades"`
}

type AppPrefs struct {
	Theme             Theme `json:"theme"`
	Unit              Unit  `json:"unit"`
	ShowStocksSection bool  `json:"show_stocks_section"`
	ZenMode           bool  `json:"zen_mode"`
}

type AppPrefsPatch struct {
	Theme             *Theme `json:"theme,omitempty"`
	Unit              *Unit  `json:"unit,omitempty"`
	ShowStocksSection *bool  `json:"show_stocks_section,omitempty"`
	ZenMode           *bool  `json:"zen_mode,omitempty"`
}

// StockPrefs percentages use 0–100 units. A nil concentration threshold disables that alert.
type StockPrefs struct {
	ConcentrationPct    *Decimal `json:"concentration_pct"`
	ETFConcentrationPct *Decimal `json:"etf_concentration_pct"`
	StopAlertPct        Decimal  `json:"stop_alert_pct"`
	TargetAlertPct      Decimal  `json:"target_alert_pct"`
	CashBandLowPct      Decimal  `json:"cash_band_low_pct"`
	CashBandHighPct     Decimal  `json:"cash_band_high_pct"`
	Benchmark           string   `json:"benchmark"`
	RiskFreePct         Decimal  `json:"risk_free_pct"`
}

type PatternCardInput struct {
	Title          string  `json:"title"`
	Category       string  `json:"category"`
	Summary        string  `json:"summary"`
	BookName       string  `json:"book_name"`
	ChapterRef     string  `json:"chapter_ref"`
	PrintPage      string  `json:"print_page"`
	PDFPage        string  `json:"pdf_page"`
	IsBookExplicit bool    `json:"is_book_explicit"`
	AttachmentID   *string `json:"attachment_id"`
}

type PatternCard struct {
	PatternCardInput
	ID        string    `json:"id"`
	CreatedAt Timestamp `json:"created_at"`
}

type ReasoningEffort string

const (
	ReasoningEffortLow  ReasoningEffort = "low"
	ReasoningEffortHigh ReasoningEffort = "high"
	ReasoningEffortNone ReasoningEffort = "none"
)

type AIConfig struct {
	MaxTokens       int                 `json:"max_tokens"`
	ReasoningEffort ReasoningEffort     `json:"reasoning_effort"`
	Jev             AISubEndpointConfig `json:"jev"`
	Embedding       AISubEndpointConfig `json:"embedding"`
	Search          AISearchConfig      `json:"search"`
	BaseURL         string              `json:"base_url"`
	Model           string              `json:"model"`
	HasAPIKey       bool                `json:"has_api_key"`
	APIKeyPreview   string              `json:"api_key_preview,omitempty"`
	Configured      bool                `json:"configured"`
}

type AIConfigInput struct {
	MaxTokens       *int                      `json:"max_tokens,omitempty"`
	ReasoningEffort *ReasoningEffort          `json:"reasoning_effort,omitempty"`
	Jev             *AISubEndpointConfigInput `json:"jev,omitempty"`
	Embedding       *AISubEndpointConfigInput `json:"embedding,omitempty"`
	Search          *AISearchConfigInput      `json:"search,omitempty"`
	BaseURL         string                    `json:"base_url"`
	Model           string                    `json:"model"`
	APIKey          *string                   `json:"api_key,omitempty"`
	ClearAPIKey     *bool                     `json:"clear_api_key,omitempty"`
}

type AIConnectionTestInput struct {
	Target *string `json:"target,omitempty"`
}

type AIConnectionResult struct {
	LatencyMS int64  `json:"latency_ms"`
	Detail    string `json:"detail"`
	Reachable bool   `json:"reachable"`
	Model     string `json:"model"`
}

type BackupInfo struct {
	SchemaVersion   int       `json:"schema_version"`
	AttachmentCount int       `json:"attachment_count"`
	CreatedAt       Timestamp `json:"created_at"`
}

type BackupRestoreResult struct {
	Restored        bool       `json:"restored"`
	RestartRequired bool       `json:"restart_required"`
	Info            BackupInfo `json:"info"`
}

type Attachment struct {
	ID        string    `json:"id"`
	Filename  string    `json:"filename"`
	MimeType  string    `json:"mime_type"`
	SizeBytes int64     `json:"size_bytes"`
	SHA256    string    `json:"sha256"`
	CreatedAt Timestamp `json:"created_at"`
	URL       string    `json:"url"`
}

type TranslateRequest struct {
	EnglishText string  `json:"english_text"`
	SourceTitle *string `json:"source_title,omitempty"`
}

type TranslateResponse struct {
	EnglishText        string `json:"english_text"`
	ChineseTranslation string `json:"chinese_translation"`
}

type DiagnoseDayRequest struct {
	JobID             *string          `json:"job_id,omitempty"`
	Section           *DiagnoseSection `json:"section,omitempty"`
	UseExternalSearch *bool            `json:"use_external_search,omitempty"`
	WorkbookID        string           `json:"workbook_id"`
	TradingDay        string           `json:"trading_day"`
}

type DiagnoseDayResponse struct {
	RunID                            string                    `json:"run_id"`
	EvidenceHash                     string                    `json:"evidence_hash"`
	ZenRedacted                      bool                      `json:"zen_redacted"`
	JevUsed                          bool                      `json:"jev_used"`
	JevDegradedReason                string                    `json:"jev_degraded_reason"`
	RetrievalMode                    string                    `json:"retrieval_mode"`
	MemoryHitCount                   int                       `json:"memory_hit_count"`
	ExternalSources                  List[ExternalContextItem] `json:"external_sources"`
	GradeComment                     string                    `json:"grade_comment"`
	MarketPhases                     List[MarketPhase]         `json:"market_phases"`
	MarketPhasesInsufficientEvidence bool                      `json:"market_phases_insufficient_evidence"`
	WorkedItems                      List[ReviewItem]          `json:"worked_items"`
	DidntItems                       List[ReviewItem]          `json:"didnt_items"`
	SuggestedPatternIDs              List[string]              `json:"suggested_pattern_ids"`
	ReflectionPrompts                List[ReflectionPrompt]    `json:"reflection_prompts"`
	TradeDrafts                      List[TradeAIDraft]        `json:"trade_drafts"`
	ExecutiveSummary                 string                    `json:"executive_summary"`
	EdgeNote                         string                    `json:"edge_note"`
	DangerNote                       string                    `json:"danger_note"`
	ExecutionNotes                   List[ExecutionNote]       `json:"execution_notes"`
	Lessons                          List[Lesson]              `json:"lessons"`
}

type UpdateState string

const (
	UpdateStateIdle           UpdateState = "IDLE"
	UpdateStateChecking       UpdateState = "CHECKING"
	UpdateStateUpToDate       UpdateState = "UP_TO_DATE"
	UpdateStateAvailable      UpdateState = "AVAILABLE"
	UpdateStateDownloading    UpdateState = "DOWNLOADING"
	UpdateStateVerifying      UpdateState = "VERIFYING"
	UpdateStateReadyToRestart UpdateState = "READY_TO_RESTART"
	UpdateStateApplying       UpdateState = "APPLYING"
	UpdateStateError          UpdateState = "ERROR"
)

type UpdateOutcomeKind string

const (
	UpdateOutcomeNone       UpdateOutcomeKind = "NONE"
	UpdateOutcomeSucceeded  UpdateOutcomeKind = "SUCCEEDED"
	UpdateOutcomeRolledBack UpdateOutcomeKind = "ROLLED_BACK"
	UpdateOutcomeFailed     UpdateOutcomeKind = "FAILED"
)

type UpdateConfig struct {
	RepoURL            string `json:"repo_url"`
	CheckIntervalHours int    `json:"check_interval_hours"`
	AutoDownload       bool   `json:"auto_download"`
	AutoApplyIdle      bool   `json:"auto_apply_idle"`
	HasToken           bool   `json:"has_token"`
	TokenPreview       string `json:"token_preview,omitempty"`
}

type UpdateConfigInput struct {
	RepoURL            *string `json:"repo_url,omitempty"`
	CheckIntervalHours *int    `json:"check_interval_hours,omitempty"`
	AutoDownload       *bool   `json:"auto_download,omitempty"`
	AutoApplyIdle      *bool   `json:"auto_apply_idle,omitempty"`
	Token              *string `json:"token,omitempty"`
	ClearToken         *bool   `json:"clear_token,omitempty"`
}

type UpdateReleaseInfo struct {
	Version           string    `json:"version"`
	PublishedAt       Timestamp `json:"published_at"`
	Notes             string    `json:"notes"`
	AssetName         string    `json:"asset_name"`
	SizeBytes         int64     `json:"size_bytes"`
	SHA256            string    `json:"sha256"`
	SignatureVerified bool      `json:"signature_verified"`
	SelfCheckPassed   bool      `json:"self_check_passed"`
}

type UpdateOutcome struct {
	Kind          UpdateOutcomeKind `json:"kind"`
	FromVersion   string            `json:"from_version,omitempty"`
	TargetVersion string            `json:"target_version,omitempty"`
	CompletedAt   *Timestamp        `json:"completed_at,omitempty"`
	Message       string            `json:"message,omitempty"`
}

type UpdateStatus struct {
	CurrentVersion  string             `json:"current_version"`
	InstanceID      string             `json:"instance_id"`
	Platform        string             `json:"platform"`
	Arch            string             `json:"arch"`
	CanSelfUpdate   bool               `json:"can_self_update"`
	DisabledReason  string             `json:"disabled_reason,omitempty"`
	State           UpdateState        `json:"state"`
	Config          UpdateConfig       `json:"config"`
	LastCheckedAt   *Timestamp         `json:"last_checked_at"`
	DownloadedBytes int64              `json:"downloaded_bytes"`
	TotalBytes      int64              `json:"total_bytes"`
	Available       *UpdateReleaseInfo `json:"available"`
	LastError       string             `json:"last_error,omitempty"`
	LastOutcome     UpdateOutcome      `json:"last_outcome"`
}

type UpdateCheckRequest struct {
	Download *bool `json:"download,omitempty"`
}

type UpdateApplyResult struct {
	Applying      bool   `json:"applying"`
	TargetVersion string `json:"target_version"`
	OldInstanceID string `json:"old_instance_id"`
	PreBackupPath string `json:"pre_backup_path"`
}

type TradingPlaybook struct {
	Enabled           bool         `json:"enabled"`
	Name              string       `json:"name"`
	ChartPlatform     string       `json:"chart_platform"`
	PrimarySymbols    List[string] `json:"primary_symbols"`
	CoreLogic         string       `json:"core_logic"`
	ReviewFocus       string       `json:"review_focus"`
	CustomSetupTags   List[string] `json:"custom_setup_tags"`
	CustomMistakeTags List[string] `json:"custom_mistake_tags"`
}
