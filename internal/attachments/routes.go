package attachments

import (
	"database/sql"
	"net/http"

	c "portfolio/internal/contracts"
)

func RegisterRoutes(mux *http.ServeMux, _ *sql.DB, _ string) {
	const prefix = c.APIPrefix + "/attachments"
	mux.HandleFunc("POST "+prefix, c.NotImplemented)
	mux.HandleFunc("GET "+prefix+"/{id}", func(w http.ResponseWriter, _ *http.Request) {
		c.WriteError(w, http.StatusNotFound, c.CodeNotFound, "Attachment not found")
	})
}
