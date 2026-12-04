package contracts

// AISubEndpointConfig exposes endpoint metadata, never plaintext or sealed keys.
type AISubEndpointConfig struct {
	Enabled       bool   `json:"enabled"`
	BaseURL       string `json:"base_url"`
	Model         string `json:"model"`
	HasAPIKey     bool   `json:"has_api_key"`
	APIKeyPreview string `json:"api_key_preview,omitempty"`
	Configured    bool   `json:"configured"`
}

// AISubEndpointConfigInput is a partial update; omission preserves saved values.
type AISubEndpointConfigInput struct {
	Enabled     *bool   `json:"enabled,omitempty"`
	BaseURL     *string `json:"base_url,omitempty"`
	Model       *string `json:"model,omitempty"`
	APIKey      *string `json:"api_key,omitempty"`
	ClearAPIKey *bool   `json:"clear_api_key,omitempty"`
}

type AISearchConfig struct {
	AISubEndpointConfig
	Provider      string       `json:"provider"`
	AllowDomains  List[string] `json:"allow_domains"`
	ReusesMainKey bool         `json:"reuses_main_key"`
}

type AISearchConfigInput struct {
	AISubEndpointConfigInput
	Provider     *string   `json:"provider,omitempty"`
	AllowDomains *[]string `json:"allow_domains,omitempty"`
}

type DiagnoseSection string

const (
	DiagnoseSectionAll                 DiagnoseSection = "ALL"
	DiagnoseSectionOverviewConclusion  DiagnoseSection = "OVERVIEW_CONCLUSION"
	DiagnoseSectionExecutionDiscipline DiagnoseSection = "EXECUTION_DISCIPLINE"
	DiagnoseSectionKeyTrades           DiagnoseSection = "KEY_TRADES"
)

type DiagnosisJobState string

const (
	DiagnosisJobPending   DiagnosisJobState = "PENDING"
	DiagnosisJobDone      DiagnosisJobState = "DONE"
	DiagnosisJobError     DiagnosisJobState = "ERROR"
	DiagnosisJobCancelled DiagnosisJobState = "CANCELLED"
)

type DayDiagnosisSectionStatus struct {
	Section      DiagnoseSection   `json:"section"`
	State        DiagnosisJobState `json:"state"`
	RunID        string            `json:"run_id,omitempty"`
	ErrorCode    string            `json:"error_code,omitempty"`
	ErrorMessage string            `json:"error_message,omitempty"`
	UpdatedAt    Timestamp         `json:"updated_at"`
}

type DayDiagnosisJob struct {
	JobID      string                          `json:"job_id"`
	WorkbookID string                          `json:"workbook_id"`
	TradingDay string                          `json:"trading_day"`
	Active     bool                            `json:"active"`
	StartedAt  Timestamp                       `json:"started_at"`
	UpdatedAt  Timestamp                       `json:"updated_at"`
	Sections   List[DayDiagnosisSectionStatus] `json:"sections"`
}

type CancelDayDiagnosisRequest struct {
	WorkbookID string  `json:"workbook_id"`
	TradingDay string  `json:"trading_day"`
	JobID      *string `json:"job_id,omitempty"`
}

type CancelDayDiagnosisResponse struct {
	Cancelled bool   `json:"cancelled"`
	JobID     string `json:"job_id,omitempty"`
}

type AIStreamKind string

const (
	AIStreamKindTool     AIStreamKind = "TOOL"
	AIStreamKindThinking AIStreamKind = "THINKING"
	AIStreamKindContent  AIStreamKind = "CONTENT"
)

type AIStreamEvent struct {
	Seq        int64           `json:"seq"`
	Section    DiagnoseSection `json:"section"`
	Kind       AIStreamKind    `json:"kind"`
	Delta      string          `json:"delta"`
	OccurredAt Timestamp       `json:"occurred_at"`
}

// ExternalContextItem carries source attribution and the effective cutoff.
type ExternalContextItem struct {
	Title       string     `json:"title"`
	URL         string     `json:"url"`
	Source      string     `json:"source"`
	Content     string     `json:"content"`
	PublishedAt *Timestamp `json:"published_at"`
	RetrievedAt Timestamp  `json:"retrieved_at"`
	CutoffAt    Timestamp  `json:"cutoff_at"`
}

// TradeAIDraft is review-only. ExpectedRevision is the evidence revision; the
// caller must explicitly select/accept proposed fields before PATCHing a trade.
type TradeAIDraft struct {
	TradeReviewPatch
	TradeID              string `json:"trade_id"`
	Evidence             string `json:"evidence"`
	InsufficientEvidence bool   `json:"insufficient_evidence"`
}

type DiagnoseTradeRequest struct {
	TradeID           string `json:"trade_id"`
	UseExternalSearch *bool  `json:"use_external_search,omitempty"`
}

type BatchSuggestTradesRequest struct {
	TradeIDs          List[string] `json:"trade_ids"`
	UseExternalSearch *bool        `json:"use_external_search,omitempty"`
}

type BatchSuggestTradesResponse struct {
	RunID             string             `json:"run_id"`
	ZenRedacted       bool               `json:"zen_redacted"`
	JevUsed           bool               `json:"jev_used"`
	JevDegradedReason string             `json:"jev_degraded_reason"`
	TradeDrafts       List[TradeAIDraft] `json:"trade_drafts"`
}

// Lists keep both CSV dimensions non-null on the wire, including empty rows.
type CSVMappingSuggestRequest struct {
	Domain     ImportDomain       `json:"domain"`
	Headers    List[string]       `json:"headers"`
	SampleRows List[List[string]] `json:"sample_rows"`
}

type CSVMappingSuggestResponse struct {
	ColumnMapping map[string]string `json:"column_mapping"`
	DateTimeZone  *string           `json:"date_time_zone,omitempty"`
	Warnings      List[string]      `json:"warnings"`
	ZenRedacted   bool              `json:"zen_redacted"`
}

type ExtractPatternCardRequest struct {
	Text         string  `json:"text"`
	AttachmentID *string `json:"attachment_id,omitempty"`
	BookName     *string `json:"book_name,omitempty"`
	ChapterRef   *string `json:"chapter_ref,omitempty"`
}

type ExtractPatternCardResponse struct {
	Cards       List[PatternCardInput] `json:"cards"`
	Warnings    List[string]           `json:"warnings"`
	ZenRedacted bool                   `json:"zen_redacted"`
}

type AnalyticsAuditRequest struct {
	AnalyticsFilter
	UseExternalSearch *bool `json:"use_external_search,omitempty"`
}

type AnalyticsAuditResponse struct {
	RunID                string           `json:"run_id"`
	Summary              string           `json:"summary"`
	Findings             List[ReviewItem] `json:"findings"`
	Lessons              List[Lesson]     `json:"lessons"`
	ZenRedacted          bool             `json:"zen_redacted"`
	InsufficientEvidence bool             `json:"insufficient_evidence"`
}

type StockAuditRequest struct {
	StockFilter
	UseExternalSearch *bool `json:"use_external_search,omitempty"`
}

type StockAuditResponse struct {
	RunID                string                    `json:"run_id"`
	Summary              string                    `json:"summary"`
	Findings             List[ReviewItem]          `json:"findings"`
	ExternalSources      List[ExternalContextItem] `json:"external_sources"`
	ZenRedacted          bool                      `json:"zen_redacted"`
	InsufficientEvidence bool                      `json:"insufficient_evidence"`
}

type FetchReferenceRequest struct {
	URL        string `json:"url"`
	TradingDay string `json:"trading_day"`
}

type FetchReferenceResponse struct {
	Item          *ExternalContextItem `json:"item"`
	RequiresPaste bool                 `json:"requires_paste"`
	Detail        string               `json:"detail"`
}

type MemoryKind string

const (
	MemoryKindBookNote   MemoryKind = "BOOK_NOTE"
	MemoryKindEpisode    MemoryKind = "EPISODE"
	MemoryKindHabitTrend MemoryKind = "HABIT_TREND"
	MemoryKindMacroEvent MemoryKind = "MACRO_EVENT"
)

// MemoryEntry excludes embedding bytes and derived tokenization from the API.
type MemoryEntry struct {
	ID             string       `json:"id"`
	Kind           MemoryKind   `json:"kind"`
	WorkbookID     *string      `json:"workbook_id"`
	TopicKey       string       `json:"topic_key"`
	SourceType     string       `json:"source_type"`
	SourceID       string       `json:"source_id"`
	SourceRevision int          `json:"source_revision"`
	TradingDay     string       `json:"trading_day"`
	Symbol         string       `json:"symbol"`
	Title          string       `json:"title"`
	ContentMD      string       `json:"content_md"`
	Tags           List[string] `json:"tags"`
	EmbeddingModel string       `json:"embedding_model"`
	EmbeddingDims  int          `json:"embedding_dims"`
	ContentSHA256  string       `json:"content_sha256"`
	UpdatedAt      Timestamp    `json:"updated_at"`
}

type MemoryEntryInput struct {
	Kind           MemoryKind   `json:"kind"`
	WorkbookID     *string      `json:"workbook_id,omitempty"`
	TopicKey       *string      `json:"topic_key,omitempty"`
	SourceType     *string      `json:"source_type,omitempty"`
	SourceID       *string      `json:"source_id,omitempty"`
	SourceRevision *int         `json:"source_revision,omitempty"`
	TradingDay     *string      `json:"trading_day,omitempty"`
	Symbol         *string      `json:"symbol,omitempty"`
	Title          string       `json:"title"`
	ContentMD      string       `json:"content_md"`
	Tags           List[string] `json:"tags"`
}

type MemoryImportMarkdownRequest struct {
	Title      string       `json:"title"`
	Markdown   string       `json:"markdown"`
	WorkbookID *string      `json:"workbook_id,omitempty"`
	Tags       List[string] `json:"tags"`
}

type MemoryImportMarkdownResult struct {
	Entries  List[MemoryEntry] `json:"entries"`
	Imported int               `json:"imported"`
	Skipped  int               `json:"skipped"`
}

// MemorySearchQuery is shared by listing and searching. Search requires Q;
// listing accepts omission. WorkbookID limits workbook-owned memories.
type MemorySearchQuery struct {
	Q          *string     `json:"q,omitempty"`
	Kind       *MemoryKind `json:"kind,omitempty"`
	WorkbookID *string     `json:"workbook_id,omitempty"`
	Symbol     *string     `json:"symbol,omitempty"`
	DateFrom   *string     `json:"date_from,omitempty"`
	DateTo     *string     `json:"date_to,omitempty"`
	Limit      *int        `json:"limit,omitempty"`
	Offset     *int        `json:"offset,omitempty"`
}

type MemorySearchHit struct {
	Entry   MemoryEntry `json:"entry"`
	Score   Decimal     `json:"score"`
	Snippet string      `json:"snippet"`
}

type MemorySearchResponse struct {
	Hits              List[MemorySearchHit] `json:"hits"`
	RetrievalMode     string                `json:"retrieval_mode"`
	JevUsed           bool                  `json:"jev_used"`
	JevDegradedReason string                `json:"jev_degraded_reason"`
}

type MemoryStatus struct {
	EntryCount     int            `json:"entry_count"`
	CountsByKind   map[string]int `json:"counts_by_kind"`
	IndexedCount   int            `json:"indexed_count"`
	EmbeddingCount int            `json:"embedding_count"`
	EmbeddingModel string         `json:"embedding_model"`
	RetrievalMode  string         `json:"retrieval_mode"`
	IndexReady     bool           `json:"index_ready"`
}

type DayChatQuery struct {
	WorkbookID string `json:"workbook_id"`
	TradingDay string `json:"trading_day"`
}

type DayChatRequest struct {
	WorkbookID        string `json:"workbook_id"`
	TradingDay        string `json:"trading_day"`
	Message           string `json:"message"`
	UseExternalSearch *bool  `json:"use_external_search,omitempty"`
}

type DayChatTurn struct {
	ID               string       `json:"id"`
	Question         string       `json:"question"`
	AnswerMD         string       `json:"answer_md"`
	ReasoningSummary string       `json:"reasoning_summary,omitempty"`
	CitedTitles      List[string] `json:"cited_titles"`
	ZenRedacted      bool         `json:"zen_redacted"`
	Model            string       `json:"model"`
	CreatedAt        Timestamp    `json:"created_at"`
}

type DayChatThread struct {
	WorkbookID string            `json:"workbook_id"`
	TradingDay string            `json:"trading_day"`
	ZenMode    bool              `json:"zen_mode"`
	Turns      List[DayChatTurn] `json:"turns"`
}
