// Package paagent owns immutable chart snapshots and cancellable analysis runs.
package paagent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"portfolio/internal/ai"
	c "portfolio/internal/contracts"
	"portfolio/internal/marketdata"
	"portfolio/internal/memory"
)

type requestError struct {
	status  int
	message string
}

func (e requestError) Error() string { return e.message }
func invalid(message string) error   { return requestError{400, message} }
func conflict(message string) error  { return requestError{409, message} }

type runJob struct {
	mu         sync.Mutex
	detail     c.AgentRunDetail
	events     []c.AgentStreamEvent
	changed    chan struct{}
	ctx        context.Context
	cancel     context.CancelFunc
	done       chan struct{}
	running    bool
	chatting   bool
	chatCancel context.CancelFunc
	chatDone   chan struct{}
	persistErr error
	deleting   bool
	deleted    bool
}

type Engine struct {
	ledger, store *sql.DB
	stateDir      string
	market        *marketdata.Engine
	memory        *memory.Engine
	ctx           context.Context
	cancel        context.CancelFunc
	mu            sync.Mutex // protects lifecycle admission and jobs; never acquired while holding job.mu
	jobs          map[string]*runJob
	wg            sync.WaitGroup
	closing       bool
	closeOnce     sync.Once
	closeErr      error
}

func sqliteURI(path string, windows bool) string {
	path = filepath.ToSlash(path)
	if windows {
		path = strings.ReplaceAll(path, `\`, "/")
		if len(path) > 1 && path[1] == ':' {
			path = "/" + path
		}
	}
	u := url.URL{Scheme: "file", Path: path}
	return u.String()
}

func New(ledger *sql.DB, stateDir string, market *marketdata.Engine, mem *memory.Engine) (*Engine, error) {
	if ledger == nil || market == nil {
		return nil, errors.New("chart agent requires ledger and market engines")
	}
	name := ":memory:"
	if stateDir != "" {
		if err := os.MkdirAll(stateDir, 0700); err != nil {
			return nil, err
		}
		p, err := filepath.Abs(filepath.Join(stateDir, "pa_agent.db"))
		if err != nil {
			return nil, err
		}
		name = sqliteURI(p, runtime.GOOS == "windows")
	}
	db, err := sql.Open("sqlite", name)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS pa_agent_runs (
 id TEXT PRIMARY KEY NOT NULL, symbol TEXT NOT NULL, interval TEXT NOT NULL, state TEXT NOT NULL,
 created_at TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), events TEXT NOT NULL CHECK(json_valid(events))) STRICT;
 CREATE INDEX IF NOT EXISTS pa_agent_runs_lookup ON pa_agent_runs(symbol,interval,created_at DESC);
 CREATE TABLE IF NOT EXISTS pa_agent_followups (
 id TEXT PRIMARY KEY NOT NULL, run_id TEXT NOT NULL REFERENCES pa_agent_runs(id) ON DELETE CASCADE,
 turn INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(run_id,turn)) STRICT;`)
	if err != nil {
		return nil, errors.Join(err, db.Close())
	}
	// Interrupted runs cannot resume an upstream generation after a process restart.
	_, err = db.Exec(`UPDATE pa_agent_runs SET state='CANCELLED', payload=json_set(payload,'$.state','CANCELLED','$.error_message','进程已退出，请重新提交分析') WHERE state NOT IN ('DONE','ERROR','CANCELLED')`)
	if err != nil {
		return nil, errors.Join(err, db.Close())
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Engine{ledger: ledger, store: db, stateDir: stateDir, market: market, memory: mem, ctx: ctx, cancel: cancel, jobs: map[string]*runJob{}}, nil
}

// begin admits request work atomically with shutdown. Close also cancels slow HTTP work.
func (e *Engine) begin(parent context.Context) (context.Context, func(), error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closing {
		return nil, nil, conflict("盘面引擎正在关闭")
	}
	e.wg.Add(1)
	ctx, cancel := context.WithCancel(parent)
	stop := context.AfterFunc(e.ctx, cancel)
	return ctx, func() { stop(); cancel(); e.wg.Done() }, nil
}
func (e *Engine) Close() error {
	e.closeOnce.Do(func() {
		e.mu.Lock()
		e.closing = true
		e.cancel()
		e.mu.Unlock()
		e.wg.Wait()
		e.closeErr = e.store.Close()
	})
	return e.closeErr
}
func (e *Engine) HasActiveJobs() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, j := range e.jobs {
		j.mu.Lock()
		active := j.running || j.chatting
		j.mu.Unlock()
		if active {
			return true
		}
	}
	return false
}
func terminal(state c.AgentRunState) bool {
	return state == c.AgentRunStateDone || state == c.AgentRunStateError || state == c.AgentRunStateCancelled
}
func newID() string { return uuid.NewString() }

// scrubJSON traverses strings, not encoded JSON: escaped newlines cannot split monetary tokens.
func scrubJSON(v any) ([]byte, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var tree any
	dec := json.NewDecoder(strings.NewReader(string(b)))
	dec.UseNumber()
	if err = dec.Decode(&tree); err != nil {
		return nil, err
	}
	var scrub func(any) any
	scrub = func(v any) any {
		switch x := v.(type) {
		case string:
			return ai.ScrubCurrency(x)
		case []any:
			for i := range x {
				x[i] = scrub(x[i])
			}
		case map[string]any:
			for k, v := range x {
				x[k] = scrub(v)
			}
		}
		return v
	}
	return json.Marshal(scrub(tree))
}
func cloneDetail(d c.AgentRunDetail) (c.AgentRunDetail, error) {
	var out c.AgentRunDetail
	b, err := scrubJSON(d)
	if err == nil {
		err = json.Unmarshal(b, &out)
	}
	return out, err
}

// saveLocked requires job.mu. Followups have a separate table and are never duplicated in payload.
func (e *Engine) saveLocked(j *runJob) error {
	d := j.detail
	d.Followups = nil
	payload, err := scrubJSON(d)
	if err != nil {
		return err
	}
	events, err := scrubJSON(j.events)
	if err != nil {
		return err
	}
	_, err = e.store.Exec(`INSERT INTO pa_agent_runs(id,symbol,interval,state,created_at,payload,events) VALUES(?,?,?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET state=excluded.state,payload=excluded.payload,events=excluded.events`,
		d.ID, d.Symbol, d.Interval, d.State, d.CreatedAt.Format(time.RFC3339Nano), string(payload), string(events))
	return err
}
func (e *Engine) job(ctx context.Context, id string) (*runJob, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if j := e.jobs[id]; j != nil {
		return j, nil
	}
	var payload, events string
	if err := e.store.QueryRowContext(ctx, "SELECT payload,events FROM pa_agent_runs WHERE id=?", id).Scan(&payload, &events); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, requestError{404, "找不到分析记录"}
		}
		return nil, err
	}
	j := &runJob{changed: make(chan struct{}), done: make(chan struct{})}
	if err := json.Unmarshal([]byte(payload), &j.detail); err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(events), &j.events); err != nil {
		return nil, err
	}
	rows, err := e.store.QueryContext(ctx, "SELECT payload FROM pa_agent_followups WHERE run_id=? ORDER BY turn", id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw string
		var turn c.AgentFollowupTurn
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &turn); err != nil {
			return nil, err
		}
		j.detail.Followups = append(j.detail.Followups, turn)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	close(j.done)
	e.jobs[id] = j
	return j, nil
}
func (e *Engine) privacy(ctx context.Context) bool {
	zen, err := ai.IsZenMode(ctx, e.ledger)
	return err != nil || zen
}
func (e *Engine) Get(ctx context.Context, id string) (c.AgentRunDetail, error) {
	j, err := e.job(ctx, id)
	if err != nil {
		return c.AgentRunDetail{}, err
	}
	zen := e.privacy(ctx)
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.deleted {
		return c.AgentRunDetail{}, requestError{404, "找不到分析记录"}
	}
	if zen && !j.detail.ZenRedacted {
		j.detail.ZenRedacted = true
		if err = e.saveLocked(j); err != nil {
			return c.AgentRunDetail{}, err
		}
	}
	return cloneDetail(j.detail)
}
func (e *Engine) List(ctx context.Context, symbol string, interval c.KlineInterval, limit int) ([]c.AgentRunSummary, error) {
	if limit == 0 {
		limit = 50
	}
	if limit < 1 || limit > 200 {
		return nil, invalid("limit 必须在 1..200 之间")
	}
	rows, err := e.store.QueryContext(ctx, `SELECT payload FROM pa_agent_runs WHERE (?='' OR symbol=?) AND (?='' OR interval=?) ORDER BY created_at DESC,id DESC LIMIT ?`, symbol, symbol, interval, interval, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []c.AgentRunSummary{}
	for rows.Next() {
		var raw string
		var d c.AgentRunDetail
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &d); err != nil {
			return nil, err
		}
		out = append(out, d.AgentRunSummary)
	}
	return out, rows.Err()
}
func (e *Engine) previous(ctx context.Context, symbol string, interval c.KlineInterval, workbookID *string) (*c.AgentRunDetail, error) {
	var raw string
	workbook := ""
	if workbookID != nil {
		workbook = *workbookID
	}
	err := e.store.QueryRowContext(ctx, `SELECT payload FROM pa_agent_runs WHERE symbol=? AND interval=? AND state='DONE'
 AND COALESCE(json_extract(payload,'$.workbook_id'),json_extract(payload,'$.mounted_context.workbook_id'),'')=?
 ORDER BY created_at DESC,id DESC LIMIT 1`, symbol, interval, workbook).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var d c.AgentRunDetail
	err = json.Unmarshal([]byte(raw), &d)
	return &d, err
}
func emitLocked(j *runJob, stage string, kind c.AgentStreamEventKind, delta string) {
	j.events = append(j.events, c.AgentStreamEvent{Seq: int64(len(j.events) + 1), RunID: j.detail.ID, Stage: stage, Kind: kind, Delta: ai.ScrubCurrency(delta), State: j.detail.State, OccurredAt: time.Now().UTC()})
	close(j.changed)
	j.changed = make(chan struct{})
}
func (e *Engine) Cancel(ctx context.Context, id string) (c.AgentCancelResponse, error) {
	out := c.AgentCancelResponse{RunID: id}
	j, err := e.job(ctx, id)
	if err != nil {
		return out, err
	}
	j.mu.Lock()
	if j.deleted || j.deleting {
		j.mu.Unlock()
		return out, requestError{404, "找不到分析记录"}
	}
	var chatDone <-chan struct{}
	if j.chatting {
		j.chatCancel()
		chatDone = j.chatDone
		out.Cancelled = true
	}
	var runDone <-chan struct{}
	if j.running {
		j.cancel()
		runDone = j.done
		out.Cancelled = true
	}
	j.mu.Unlock()
	if chatDone != nil {
		select {
		case <-chatDone:
		case <-ctx.Done():
			return out, ctx.Err()
		}
	}
	if runDone != nil {
		select {
		case <-runDone:
		case <-ctx.Done():
			return out, ctx.Err()
		}
		j.mu.Lock()
		persistErr := j.persistErr
		j.mu.Unlock()
		if persistErr != nil {
			return out, persistErr
		}
	}
	return out, nil
}
func (e *Engine) Delete(ctx context.Context, id string) error {
	j, err := e.job(ctx, id)
	if err != nil {
		return err
	}
	j.mu.Lock()
	if j.deleting || j.deleted {
		j.mu.Unlock()
		return requestError{404, "找不到分析记录"}
	}
	j.deleting = true
	defer func() { j.mu.Lock(); j.deleting = false; j.mu.Unlock() }()
	var chatDone <-chan struct{}
	if j.chatting {
		j.chatCancel()
		chatDone = j.chatDone
	}
	if j.cancel != nil {
		j.cancel()
	}
	done := j.done
	j.mu.Unlock()
	if chatDone != nil {
		select {
		case <-chatDone:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	select {
	case <-done:
	case <-ctx.Done():
		return ctx.Err()
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if _, err = e.store.ExecContext(ctx, "DELETE FROM pa_agent_runs WHERE id=?", id); err != nil {
		return err
	}
	j.deleted = true
	close(j.changed)
	j.changed = make(chan struct{})
	return nil
}
func contextualError(stage string, err error) string {
	return fmt.Sprintf("%s失败：%s", stage, ai.ScrubCurrency(err.Error()))
}
