// Package ai provides review-only helpers. AI drafts never modify a trade or
// accepted daily review; users explicitly accept them with revision guards.
package ai

import (
	"context"
	"database/sql"
	"net/http"

	c "portfolio/internal/contracts"
)

// Context hooks receive the historical cutoff. Implementations must exclude
// later evidence. The outbound privacy boundary also sanitizes hook results.
type HistoryBundle struct {
	Payload           any
	CoachContext      any
	MemoryHitCount    int
	RetrievalMode     string
	JevUsed           bool
	JevDegradedReason string
}
type HistoryContextFunc func(context.Context, c.DiagnoseDayRequest) (HistoryBundle, error)
type MacroEventsFunc func(context.Context, string) ([]c.MacroEvent, error)
type PromptContext struct {
	Scope         string
	DefaultPrompt string
	Evidence      []byte
}
type PromptFunc func(context.Context, PromptContext) (string, error)
type DayEvidenceHasher func(context.Context, *sql.DB, string, string) (string, error)
type Option func(*service)
type MarketSummaryFunc func(context.Context, string, string, []string) ([]map[string]any, error)

func WithMarketSummary(fn MarketSummaryFunc) Option {
	return func(s *service) { s.marketSummary = fn }
}

func WithDayEvidenceHasher(fn DayEvidenceHasher) Option { return func(s *service) { s.dayHasher = fn } }

func WithHistoryContext(fn HistoryContextFunc) Option { return func(s *service) { s.history = fn } }
func WithMacroEvents(fn MacroEventsFunc) Option       { return func(s *service) { s.macro = fn } }
func WithPrompt(fn PromptFunc) Option                 { return func(s *service) { s.prompt = fn } }

// WithJobActivity exposes this router's registry without global cross-ledger state.
func WithJobActivity(receive func(func() bool)) Option {
	return func(s *service) { receive(s.jobs.hasActiveJobs) }
}

type service struct {
	database      *sql.DB
	stateDir      string
	client        *http.Client
	fetchClient   *http.Client
	history       HistoryContextFunc
	macro         MacroEventsFunc
	prompt        PromptFunc
	dayHasher     DayEvidenceHasher
	bookSearch    BookSearchFunc
	marketSummary MarketSummaryFunc
	jobs          *jobRegistry
}

func newService(database *sql.DB, stateDir string) service {
	return service{database: database, stateDir: stateDir, client: gatewayClient, fetchClient: newReferenceClient(), jobs: newJobRegistry()}
}
func RegisterRoutes(mux *http.ServeMux, database *sql.DB, stateDir string) {
	RegisterRoutesWithOptions(mux, database, stateDir)
}
func RegisterRoutesWithOptions(mux *http.ServeMux, database *sql.DB, stateDir string, opts ...Option) {
	a := newService(database, stateDir)
	for _, opt := range opts {
		opt(&a)
	}
	for method, handler := range map[string]http.HandlerFunc{"GET": a.getDayChat, "POST": a.postDayChat, "DELETE": a.deleteDayChat} {
		mux.HandleFunc(method+" "+c.APIPrefix+"/ai/day-chat", func(w http.ResponseWriter, r *http.Request) {
			ctx := withTaskPrivacy(r.Context())
			if _, err := a.zenMode(ctx); err != nil {
				aiError(w, r, err)
				return
			}
			handler(w, r.WithContext(ctx))
		})
	}
	mux.HandleFunc("GET "+c.APIPrefix+"/ai/diagnose-day/stream", a.streamDiagnosisDay)
	mux.HandleFunc("GET "+c.APIPrefix+"/ai/diagnose-day/jobs", a.listDiagnosisJobs)
	mux.HandleFunc("POST "+c.APIPrefix+"/ai/diagnose-day/cancel", a.cancelDiagnosisDay)
	for path, handler := range map[string]http.HandlerFunc{
		"translate": a.translate, "diagnose-day": a.diagnoseDay, "diagnose-trade": a.diagnoseTrade,
		"batch-suggest-trades": a.batchSuggestTrades, "suggest-csv-mapping": a.suggestCSVMapping,
		"extract-pattern-card": a.extractPatternCard, "audit-analytics": a.auditAnalytics,
		"audit-stocks": a.auditStocks, "fetch-reference": a.fetchReference,
	} {
		mux.HandleFunc("POST "+c.APIPrefix+"/ai/"+path, func(w http.ResponseWriter, r *http.Request) {
			ctx := withTaskPrivacy(r.Context())
			if _, err := a.zenMode(ctx); err != nil {
				aiError(w, r, err)
				return
			}
			handler(w, r.WithContext(ctx))
		})
	}
}
func badRequest(w http.ResponseWriter, message string) {
	c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, message)
}
