package ai

import (
	"context"
	"testing"

	c "portfolio/internal/contracts"
)

func TestUpdateGuardWaitsForCancelledWorkers(t *testing.T) {
	registry := newJobRegistry()
	job, result, execute := registry.start(c.DiagnoseDayRequest{WorkbookID: "update", TradingDay: "2026-01-02"}, c.DiagnoseSectionAll)
	if !execute || !registry.hasActiveJobs() {
		t.Fatal("diagnosis not counted")
	}
	registry.stop(job, context.Canceled)
	if !registry.hasActiveJobs() {
		t.Fatal("cancelled worker can still write until it unwinds")
	}
	registry.finish(job, result, c.DiagnoseDayResponse{}, context.Canceled)
	if registry.hasActiveJobs() {
		t.Fatal("finished worker still active")
	}
	registry.finish(job, result, c.DiagnoseDayResponse{}, context.Canceled)
	if registry.executing != 0 {
		t.Fatal("duplicate finish corrupted worker count")
	}
}
