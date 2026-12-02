package ai

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	c "portfolio/internal/contracts"
)

type diagnosisResult struct {
	status    c.DayDiagnosisSectionStatus
	done      chan struct{}
	response  c.DiagnoseDayResponse
	err       error
	executing bool // remains true while a cancelled worker is still unwinding
}

// Each pointer is one execution generation. ctx, cancel and done are immutable
// after publication; restarting a logical JobID creates a new generation.
type diagnosisJob struct {
	metadata c.DayDiagnosisJob
	ctx      context.Context
	cancel   context.CancelFunc
	sections map[c.DiagnoseSection]*diagnosisResult
	// Stream state shares the registry mutex with the job lifecycle.
	seq         int64
	replay      []c.AIStreamEvent
	replayBytes int
	subscribers map[chan c.AIStreamEvent]struct{}
	done        chan struct{}
}
type jobRegistry struct {
	mu           sync.Mutex
	jobs         map[string]*diagnosisJob
	cancelledIDs map[string]time.Time
	executing    int
}

func newJobRegistry() *jobRegistry {
	return &jobRegistry{jobs: make(map[string]*diagnosisJob), cancelledIDs: make(map[string]time.Time)}
}
func jobKey(workbook, day string) string { return workbook + "\x00" + day }

func validJobID(s string) bool {
	if len(s) < 8 || len(s) > 96 {
		return false
	}
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if !((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-') {
			return false
		}
	}
	return true
}

// start returns an existing pending execution for duplicate requests. All state
// and result publication is protected by mu; closing done publishes the result.
func (r *jobRegistry) start(in c.DiagnoseDayRequest, section c.DiagnoseSection) (*diagnosisJob, *diagnosisResult, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now().UTC()
	r.prune(now)
	reqID := ""
	if in.JobID != nil {
		reqID = strings.TrimSpace(*in.JobID)
	}
	if reqID != "" {
		if _, cancelled := r.cancelledIDs[reqID]; cancelled {
			closed := make(chan struct{})
			close(closed)
			return nil, &diagnosisResult{
				status: c.DayDiagnosisSectionStatus{Section: section, State: c.DiagnosisJobCancelled, ErrorCode: string(c.CodeTimeout), ErrorMessage: "诊断已取消", UpdatedAt: now},
				done:   closed,
				err:    context.Canceled,
			}, false
		}
	}
	key := jobKey(in.WorkbookID, in.TradingDay)
	job := r.jobs[key]
	if job != nil && job.metadata.Active && job.ctx.Err() != nil {
		r.stopLocked(job, job.ctx.Err())
	}
	if job != nil && job.metadata.Active && reqID != "" && job.metadata.JobID != reqID {
		closed := make(chan struct{})
		close(closed)
		return nil, &diagnosisResult{
			status: c.DayDiagnosisSectionStatus{Section: section, State: c.DiagnosisJobError, ErrorCode: string(c.CodeConflict), ErrorMessage: "该交易日已有正在运行的诊断任务", UpdatedAt: now},
			done:   closed,
			err:    &gatewayError{http.StatusConflict, c.CodeConflict, "该交易日已有正在运行的诊断任务"},
		}, false
	}
	if job == nil || !job.metadata.Active {
		assignedID := reqID
		if assignedID == "" {
			assignedID = "job_" + strings.TrimPrefix(newRunID(), "ai_")
		}
		parent := withTaskPrivacy(context.Background())
		metadata := c.DayDiagnosisJob{JobID: assignedID, WorkbookID: in.WorkbookID, TradingDay: in.TradingDay, Active: true, StartedAt: now, UpdatedAt: now}
		sections := make(map[c.DiagnoseSection]*diagnosisResult)
		var seq int64
		if job != nil && reqID != "" && job.metadata.JobID == reqID {
			// Carry only logical-job state across generations. Completed results
			// are immutable; the maps, streams and cancellation lifetime are not shared.
			parent = shareTaskPrivacy(parent, job.ctx)
			metadata.StartedAt = job.metadata.StartedAt
			seq = job.seq
			for key, result := range job.sections {
				sections[key] = result
			}
		}
		ctx, cancel := context.WithTimeout(parent, gatewayTimeout)
		job = &diagnosisJob{
			metadata: metadata, ctx: ctx, cancel: cancel, sections: sections, seq: seq,
			subscribers: make(map[chan c.AIStreamEvent]struct{}), done: make(chan struct{}),
		}
		r.jobs[key] = job
		currentJob := job
		go func() { <-ctx.Done(); r.stopIfCtx(currentJob, ctx) }()
	}
	if result := job.sections[section]; result != nil && result.status.State == c.DiagnosisJobPending {
		return job, result, false
	}
	result := &diagnosisResult{status: c.DayDiagnosisSectionStatus{Section: section, State: c.DiagnosisJobPending, UpdatedAt: now}, done: make(chan struct{}), executing: true}
	r.executing++
	job.sections[section] = result
	job.metadata.UpdatedAt = now
	return job, result, true
}
func safeJobError(err error) (int, c.ErrorCode, string) {
	if errors.Is(err, context.Canceled) {
		return 499, c.CodeTimeout, "诊断已取消"
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return http.StatusGatewayTimeout, c.CodeTimeout, "诊断已超时"
	}
	var invalid *configInputError
	if errors.As(err, &invalid) {
		return http.StatusBadRequest, c.CodeInvalidRequest, invalid.message
	}
	var failure *gatewayError
	if errors.As(err, &failure) {
		return failure.status, failure.code, failure.message
	}
	return http.StatusInternalServerError, c.CodeInternal, "诊断失败，请重试"
}
func (r *jobRegistry) finish(job *diagnosisJob, result *diagnosisResult, response c.DiagnoseDayResponse, err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if result.executing {
		result.executing = false
		r.executing--
	}
	if result.status.State != c.DiagnosisJobPending {
		return
	}
	if job.ctx.Err() != nil {
		err = job.ctx.Err()
	}
	r.finishSection(result, response, err)
	job.metadata.UpdatedAt = result.status.UpdatedAt
	for _, item := range job.sections {
		if item.status.State == c.DiagnosisJobPending {
			return
		}
	}
	r.closeStreamLocked(job)
	job.cancel()
	r.prune(time.Now().UTC())
}
func (r *jobRegistry) finishSection(result *diagnosisResult, response c.DiagnoseDayResponse, err error) {
	result.response, result.err = response, err
	result.status.UpdatedAt = time.Now().UTC()
	result.status.State = c.DiagnosisJobDone
	result.status.RunID = response.RunID
	if err != nil {
		result.status.RunID = ""
		result.status.State = c.DiagnosisJobError
		_, code, message := safeJobError(err)
		result.status.ErrorCode, result.status.ErrorMessage = string(code), message
		if errors.Is(err, context.Canceled) {
			result.status.State = c.DiagnosisJobCancelled
		}
	}
	close(result.done)
}
func (r *jobRegistry) stop(job *diagnosisJob, err error) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.stopLocked(job, err)
}
func (r *jobRegistry) stopIfCtx(job *diagnosisJob, ctx context.Context) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if job != nil && job.ctx == ctx {
		r.stopLocked(job, ctx.Err())
	}
}
func (r *jobRegistry) stopLocked(job *diagnosisJob, err error) bool {
	if job == nil || !job.metadata.Active {
		return false
	}
	job.cancel()
	for _, result := range job.sections {
		if result.status.State == c.DiagnosisJobPending {
			r.finishSection(result, c.DiagnoseDayResponse{}, err)
		}
	}
	if job.metadata.JobID != "" {
		r.cancelledIDs[job.metadata.JobID] = time.Now().UTC()
	}
	r.closeStreamLocked(job)
	job.metadata.UpdatedAt = time.Now().UTC()
	r.prune(job.metadata.UpdatedAt)
	return true
}
func (r *jobRegistry) cancelDay(workbook, day string, jobID *string) (bool, string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	targetID := ""
	if jobID != nil {
		targetID = strings.TrimSpace(*jobID)
	}
	job := r.jobs[jobKey(workbook, day)]
	if job == nil || !job.metadata.Active {
		if targetID != "" && validJobID(targetID) {
			r.cancelledIDs[targetID] = time.Now().UTC()
		}
		return false, ""
	}
	if targetID != "" && job.metadata.JobID != targetID {
		if validJobID(targetID) {
			r.cancelledIDs[targetID] = time.Now().UTC()
		}
		return false, job.metadata.JobID
	}
	id := job.metadata.JobID
	return r.stopLocked(job, context.Canceled), id
}
func (r *jobRegistry) prune(now time.Time) {
	for id, ts := range r.cancelledIDs {
		if now.Sub(ts) > 30*time.Minute {
			delete(r.cancelledIDs, id)
		}
	}
	inactive := make([]string, 0)
	for key, job := range r.jobs {
		if job.metadata.Active {
			continue
		}
		if now.Sub(job.metadata.UpdatedAt) > 30*time.Minute {
			delete(r.jobs, key)
		} else {
			inactive = append(inactive, key)
		}
	}
	sort.Slice(inactive, func(i, j int) bool {
		return r.jobs[inactive[i]].metadata.UpdatedAt.After(r.jobs[inactive[j]].metadata.UpdatedAt)
	})
	for _, key := range inactive[min(64, len(inactive)):] {
		delete(r.jobs, key)
	}
}
func (r *jobRegistry) list() c.List[c.DayDiagnosisJob] {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.prune(time.Now().UTC())
	out := c.List[c.DayDiagnosisJob]{}
	for _, job := range r.jobs {
		value := job.metadata
		value.Sections = c.List[c.DayDiagnosisSectionStatus]{}
		for _, section := range []c.DiagnoseSection{c.DiagnoseSectionAll, c.DiagnoseSectionOverviewConclusion, c.DiagnoseSectionExecutionDiscipline, c.DiagnoseSectionKeyTrades} {
			if result := job.sections[section]; result != nil {
				value.Sections = append(value.Sections, result.status)
			}
		}
		out = append(out, value)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].StartedAt.Equal(out[j].StartedAt) {
			return jobKey(out[i].WorkbookID, out[i].TradingDay) < jobKey(out[j].WorkbookID, out[j].TradingDay)
		}
		return out[i].StartedAt.After(out[j].StartedAt)
	})
	return out
}
func (s service) listDiagnosisJobs(w http.ResponseWriter, r *http.Request) {
	c.WriteJSON(w, http.StatusOK, s.jobs.list())
}
func (s service) cancelDiagnosisDay(w http.ResponseWriter, r *http.Request) {
	var in c.CancelDayDiagnosisRequest
	if c.DecodeJSON(w, r, &in, 4096) != nil || strings.TrimSpace(in.WorkbookID) == "" || len(in.WorkbookID) > 256 {
		badRequest(w, "Expected workbook_id and trading_day")
		return
	}
	if _, err := time.Parse(time.DateOnly, in.TradingDay); err != nil {
		badRequest(w, "Invalid trading_day; expected YYYY-MM-DD")
		return
	}
	cancelled, jobID := s.jobs.cancelDay(in.WorkbookID, in.TradingDay, in.JobID)
	c.WriteJSON(w, http.StatusOK, c.CancelDayDiagnosisResponse{Cancelled: cancelled, JobID: jobID})
}
