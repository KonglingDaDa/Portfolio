package intraday

import (
	"database/sql"
	"net/http"

	c "portfolio/internal/contracts"
)

func RegisterRoutes(mux *http.ServeMux, _ *sql.DB, _ string) {
	const prefix = c.APIPrefix + "/intraday"
	mux.HandleFunc("GET "+prefix+"/trades", c.JSONHandler(c.HistoryResult{}))
	mux.HandleFunc("GET "+prefix+"/trades/{id}", func(w http.ResponseWriter, _ *http.Request) {
		c.WriteError(w, http.StatusNotFound, c.CodeNotFound, "Trade not found")
	})
	mux.HandleFunc("GET "+prefix+"/import-batches", c.JSONHandler(c.List[c.ImportBatch]{}))
	mux.HandleFunc("POST "+prefix+"/trades", c.NotImplemented)
	mux.HandleFunc("PUT "+prefix+"/trades/{id}", c.NotImplemented)
	mux.HandleFunc("DELETE "+prefix+"/trades/{id}", c.NotImplemented)
	mux.HandleFunc("POST "+prefix+"/imports/preview", c.NotImplemented)
	mux.HandleFunc("POST "+prefix+"/imports/commit", c.NotImplemented)
	mux.HandleFunc("DELETE "+prefix+"/import-batches/{id}", c.NotImplemented)
}
