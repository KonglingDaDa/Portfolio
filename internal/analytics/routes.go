package analytics

import (
	"database/sql"
	"net/http"
	"slices"
	"time"

	c "portfolio/internal/contracts"
)

func RegisterRoutes(mux *http.ServeMux, _ *sql.DB, _ string) {
	const prefix = c.APIPrefix + "/analytics"
	mux.HandleFunc("GET "+prefix+"/overview", func(w http.ResponseWriter, r *http.Request) {
		if unit, ok := requestUnit(w, r); ok {
			c.WriteJSON(w, http.StatusOK, c.Overview{Unit: unit})
		}
	})
	mux.HandleFunc("GET "+prefix+"/last-r", c.JSONHandler(c.List[c.Last100RBar]{}))
	mux.HandleFunc("GET "+prefix+"/calendar", func(w http.ResponseWriter, r *http.Request) {
		month := r.URL.Query().Get("month")
		if _, err := time.Parse("2006-01", month); err != nil {
			c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, "Expected month YYYY-MM")
			return
		}
		c.WriteJSON(w, http.StatusOK, c.CalendarMonth{Month: month})
	})
	mux.HandleFunc("GET "+prefix+"/cross-matrix", func(w http.ResponseWriter, r *http.Request) {
		unit, ok := requestUnit(w, r)
		if !ok {
			return
		}
		x, y := c.AnalyticsDimension(r.URL.Query().Get("x")), c.AnalyticsDimension(r.URL.Query().Get("y"))
		if !validDimension(x) || !validDimension(y) {
			c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, "Invalid analytics dimension")
			return
		}
		c.WriteJSON(w, http.StatusOK, c.CrossMatrix2D{Unit: unit, X: x, Y: y})
	})
	mux.HandleFunc("GET "+prefix+"/mae-mfe", c.JSONHandler(c.List[c.MAEMFEScatterPoint]{}))
	mux.HandleFunc("GET "+prefix+"/tilt", func(w http.ResponseWriter, r *http.Request) {
		if unit, ok := requestUnit(w, r); ok {
			c.WriteJSON(w, http.StatusOK, c.TiltSummary{Unit: unit})
		}
	})
}

func requestUnit(w http.ResponseWriter, r *http.Request) (c.Unit, bool) {
	unit := c.Unit(r.URL.Query().Get("unit"))
	switch unit {
	case "", c.UnitUSD:
		return c.UnitUSD, true
	case c.UnitR:
		return c.UnitR, true
	default:
		c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, "Invalid unit")
		return "", false
	}
}

func validDimension(value c.AnalyticsDimension) bool {
	return slices.Contains([]c.AnalyticsDimension{c.AnalyticsDimensionSymbol, c.AnalyticsDimensionSession, c.AnalyticsDimensionWeekday, c.AnalyticsDimensionMarketCycle, c.AnalyticsDimensionSetup, c.AnalyticsDimensionHoldDuration, c.AnalyticsDimensionDirection, c.AnalyticsDimensionAdherence}, value)
}
