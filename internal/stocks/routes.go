package stocks

import (
	"database/sql"
	"net/http"
	"strings"
	"time"

	c "portfolio/internal/contracts"
)

func RegisterRoutes(mux *http.ServeMux, database *sql.DB, _ string) {
	const prefix = c.APIPrefix + "/stocks"
	mux.HandleFunc("GET "+prefix+"/accounts", func(w http.ResponseWriter, r *http.Request) { listAccounts(w, r, database) })
	mux.HandleFunc("GET "+prefix+"/activities", c.JSONHandler(c.StockActivityPage{}))
	mux.HandleFunc("GET "+prefix+"/holdings", c.JSONHandler(c.List[c.HoldingPosition]{}))
	mux.HandleFunc("GET "+prefix+"/overview", c.JSONHandler(c.StockOverview{Currency: "USD"}))
	mux.HandleFunc("GET "+prefix+"/performance", c.JSONHandler(c.StockPerformance{Currency: "USD"}))
	mux.HandleFunc("GET "+prefix+"/import-batches", c.JSONHandler(c.List[c.ImportBatch]{}))
	for _, route := range []string{"POST /accounts", "PUT /accounts/{id}", "POST /activities", "PUT /activities/{id}", "DELETE /activities/{id}", "POST /imports/preview", "POST /imports/commit", "DELETE /import-batches/{id}", "POST /quotes/refresh", "PUT /quotes/{symbol}", "PUT /accounts/{id}/position-plans/{symbol}"} {
		method, path, _ := strings.Cut(route, " ")
		mux.HandleFunc(method+" "+prefix+path, c.NotImplemented)
	}
}

func listAccounts(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	rows, err := database.QueryContext(r.Context(), "SELECT id, name, currency, is_archived, created_at FROM stock_accounts ORDER BY is_archived, id")
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer rows.Close()
	var items c.List[c.StockAccount]
	for rows.Next() {
		var v c.StockAccount
		var created string
		if err := rows.Scan(&v.ID, &v.Name, &v.Currency, &v.IsArchived, &created); err != nil {
			c.InternalError(w, r, err)
			return
		}
		v.CreatedAt, err = time.Parse(time.RFC3339Nano, created)
		if err != nil {
			c.InternalError(w, r, err)
			return
		}
		items = append(items, v)
	}
	if err := rows.Err(); err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, items)
}
