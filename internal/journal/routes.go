package journal

import (
	"database/sql"
	"net/http"
	"time"

	c "portfolio/internal/contracts"
)

func RegisterRoutes(mux *http.ServeMux, database *sql.DB, _ string) {
	const prefix = c.APIPrefix + "/journal"
	mux.HandleFunc("GET "+prefix+"/workbooks", func(w http.ResponseWriter, r *http.Request) { listWorkbooks(w, r, database) })
	mux.HandleFunc("GET "+prefix+"/workbooks/{id}/trades", c.JSONHandler(c.HistoryResult{}))
	mux.HandleFunc("GET "+prefix+"/workbooks/{id}/days/{day}", func(w http.ResponseWriter, r *http.Request) {
		day, workbookID := r.PathValue("day"), r.PathValue("id")
		if _, err := time.Parse(time.DateOnly, day); err != nil {
			c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, "Expected trading date YYYY-MM-DD")
			return
		}
		result := c.DailyReview{WorkbookID: workbookID, TradingDay: day, DailyReviewInput: c.DailyReviewInput{Overview: c.DailyOverview{DailyGrade: c.GradeNone}}, Discipline: c.DailyDiscipline{SuggestedGrade: c.GradeNone}}
		c.WriteJSON(w, http.StatusOK, result)
	})
	mux.HandleFunc("POST "+prefix+"/workbooks", c.NotImplemented)
	mux.HandleFunc("PUT "+prefix+"/workbooks/{id}", c.NotImplemented)
	mux.HandleFunc("PUT "+prefix+"/workbooks/{id}/days/{day}", c.NotImplemented)
}

func listWorkbooks(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	rows, err := database.QueryContext(r.Context(), "SELECT id, name, kind, include_in_stats, sort_order, is_archived, created_at FROM workbooks ORDER BY is_archived, sort_order, id")
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer rows.Close()
	var items c.List[c.Workbook]
	for rows.Next() {
		var v c.Workbook
		var created string
		if err := rows.Scan(&v.ID, &v.Name, &v.Kind, &v.IncludeInStats, &v.SortOrder, &v.IsArchived, &created); err != nil {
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
