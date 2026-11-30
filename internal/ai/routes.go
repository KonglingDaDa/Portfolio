package ai

import (
	"database/sql"
	"net/http"

	c "portfolio/internal/contracts"
)

func RegisterRoutes(mux *http.ServeMux, _ *sql.DB, _ string) {
	mux.HandleFunc("POST "+c.APIPrefix+"/ai/translate", c.NotImplemented)
	mux.HandleFunc("POST "+c.APIPrefix+"/ai/diagnose-day", c.NotImplemented)
}
