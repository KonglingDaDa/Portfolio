package memory

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"time"

	c "portfolio/internal/contracts"
)

// RegisterRoutes returns the owned engine so the server can close it on shutdown.
// Initialization failures are returned, never disguised as an empty index.
func RegisterRoutes(mux *http.ServeMux, ledgerDB *sql.DB, stateDir string, opts ...Option) (*Engine, error) {
	e, err := New(stateDir, opts...)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err = e.RebuildIndex(ctx, ledgerDB); err != nil {
		e.Close()
		return nil, err
	}
	handle := func(method, path string, f func(http.ResponseWriter, *http.Request) error) {
		mux.HandleFunc(method+" "+c.APIPrefix+"/memory"+path, func(w http.ResponseWriter, r *http.Request) {
			if err := f(w, r); err != nil {
				var v invalid
				switch {
				case errors.As(err, &v):
					c.WriteError(w, 400, c.CodeInvalidRequest, err.Error())
				case errors.Is(err, sql.ErrNoRows):
					c.WriteError(w, 404, c.CodeNotFound, "memory entry not found")
				default:
					c.InternalError(w, r, err)
				}
			}
		})
	}
	handle("GET", "/status", func(w http.ResponseWriter, r *http.Request) error {
		s, err := e.Status(r.Context(), ledgerDB)
		if err == nil {
			c.WriteJSON(w, 200, s)
		}
		return err
	})
	handle("GET", "/entries", func(w http.ResponseWriter, r *http.Request) error {
		q, err := parseQuery(r)
		if err != nil {
			return err
		}
		v, err := ListEntries(r.Context(), ledgerDB, q)
		if err == nil {
			c.WriteJSON(w, 200, v)
		}
		return err
	})
	handle("GET", "/search", func(w http.ResponseWriter, r *http.Request) error {
		q, err := parseQuery(r)
		if err != nil {
			return err
		}
		v, err := e.Search(r.Context(), ledgerDB, q)
		if err == nil {
			c.WriteJSON(w, 200, v)
		}
		return err
	})
	handle("POST", "/entries", func(w http.ResponseWriter, r *http.Request) error {
		var in *c.MemoryEntryInput
		if err := c.DecodeJSON(w, r, &in, 2<<20); err != nil || in == nil {
			return invalid("expected memory entry JSON")
		}
		v, err := e.CreateEntry(r.Context(), ledgerDB, *in)
		if err != nil {
			return err
		}
		if err = e.RebuildIndex(r.Context(), ledgerDB); err != nil {
			return err
		}
		c.WriteJSON(w, 201, v)
		return nil
	})
	handle("POST", "/import-markdown", func(w http.ResponseWriter, r *http.Request) error {
		var in *c.MemoryImportMarkdownRequest
		if err := c.DecodeJSON(w, r, &in, 8<<20); err != nil || in == nil {
			return invalid("expected Markdown import JSON")
		}
		v, err := e.ImportMarkdown(r.Context(), ledgerDB, *in)
		if err != nil {
			return err
		}
		if err = e.RebuildIndex(r.Context(), ledgerDB); err != nil {
			return err
		}
		c.WriteJSON(w, 200, v)
		return nil
	})
	handle("DELETE", "/entries/{id}", func(w http.ResponseWriter, r *http.Request) error {
		result, err := ledgerDB.ExecContext(r.Context(), `DELETE FROM memory_entries WHERE id=?`, r.PathValue("id"))
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return sql.ErrNoRows
		}
		if err = e.RebuildIndex(r.Context(), ledgerDB); err != nil {
			return err
		}
		w.WriteHeader(204)
		return nil
	})
	handle("POST", "/rebuild-index", func(w http.ResponseWriter, r *http.Request) error {
		if err := e.RebuildIndex(r.Context(), ledgerDB); err != nil {
			return err
		}
		v, err := e.Status(r.Context(), ledgerDB)
		if err == nil {
			c.WriteJSON(w, 200, v)
		}
		return err
	})
	return e, nil
}
func parseQuery(r *http.Request) (c.MemorySearchQuery, error) {
	var q c.MemorySearchQuery
	v := r.URL.Query()
	fields := map[string]**string{"q": &q.Q, "workbook_id": &q.WorkbookID, "symbol": &q.Symbol, "date_from": &q.DateFrom, "date_to": &q.DateTo}
	for k, p := range fields {
		if v.Has(k) {
			s := v.Get(k)
			*p = &s
		}
	}
	if v.Has("kind") {
		k := c.MemoryKind(v.Get("kind"))
		q.Kind = &k
	}
	for k, p := range map[string]**int{"limit": &q.Limit, "offset": &q.Offset} {
		if v.Has(k) {
			n, err := strconv.Atoi(v.Get(k))
			if err != nil {
				return q, invalid("invalid " + k)
			}
			*p = &n
		}
	}
	return q, validateQuery(q)
}
