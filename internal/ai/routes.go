// Package ai offers optional, read-only AI helpers for the local ledger.
package ai

import (
	"database/sql"
	"net/http"

	c "portfolio/internal/contracts"
)

type service struct {
	database *sql.DB
	stateDir string
	client   *http.Client
}

func newService(database *sql.DB, stateDir string) service {
	return service{database, stateDir, gatewayClient}
}

func RegisterRoutes(mux *http.ServeMux, database *sql.DB, stateDir string) {
	a := newService(database, stateDir)
	mux.HandleFunc("POST "+c.APIPrefix+"/ai/translate", a.translate)
	mux.HandleFunc("POST "+c.APIPrefix+"/ai/diagnose-day", a.diagnoseDay)
}

func badRequest(w http.ResponseWriter, message string) {
	c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, message)
}
