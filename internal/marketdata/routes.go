package marketdata

import (
	"errors"
	"net/http"
	"strconv"
	"time"

	c "portfolio/internal/contracts"
)

func writeError(w http.ResponseWriter, r *http.Request, err error) {
	var bad invalid
	if errors.As(err, &bad) {
		c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, bad.Error())
		return
	}
	c.InternalError(w, r, err)
}
func (e *Engine) RegisterRoutes(mux *http.ServeMux) {
	prefix := c.APIPrefix + "/marketdata"
	mux.HandleFunc("POST "+prefix+"/fetch", func(w http.ResponseWriter, r *http.Request) {
		var in c.KlineFetchRequest
		if err := c.DecodeJSON(w, r, &in, 64<<10); err != nil {
			writeError(w, r, invalid(err.Error()))
			return
		}
		out, err := e.Fetch(r.Context(), in)
		if err != nil {
			var bad invalid
			if errors.As(err, &bad) {
				writeError(w, r, err)
			} else {
				c.WriteError(w, http.StatusBadGateway, c.CodeInvalidRequest, err.Error())
			}
			return
		}
		c.WriteJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST "+prefix+"/import-csv", func(w http.ResponseWriter, r *http.Request) {
		// JSON escaping may expand a 16 MiB CSV by up to six times.
		var in c.KlineImportCSVRequest
		if err := c.DecodeJSON(w, r, &in, 6*maxCSVBytes+64<<10); err != nil {
			writeError(w, r, invalid(err.Error()))
			return
		}
		out, err := e.ImportCSV(r.Context(), in)
		if err != nil {
			writeError(w, r, err)
			return
		}
		c.WriteJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST "+prefix+"/backfill-excursions", func(w http.ResponseWriter, r *http.Request) {
		var in c.ExcursionBackfillRequest
		if err := c.DecodeJSON(w, r, &in, 64<<10); err != nil {
			writeError(w, r, invalid(err.Error()))
			return
		}
		out, err := e.Backfill(r.Context(), in)
		if err != nil {
			writeError(w, r, err)
			return
		}
		c.WriteJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("GET "+prefix+"/klines", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		in := c.KlineQuery{Symbol: q.Get("symbol"), Interval: c.KlineInterval(q.Get("interval"))}
		if q.Has("trade_id") {
			v := q.Get("trade_id")
			in.TradeID = &v
		}
		if q.Has("trading_day") {
			v := q.Get("trading_day")
			in.TradingDay = &v
		}
		for key, target := range map[string]**time.Time{"from_time": &in.FromTime, "to_time": &in.ToTime} {
			if q.Has(key) {
				v, err := time.Parse(time.RFC3339Nano, q.Get(key))
				if err != nil {
					writeError(w, r, invalid("无效 "+key))
					return
				}
				*target = &v
			}
		}
		if q.Has("auto_fetch") {
			v, err := strconv.ParseBool(q.Get("auto_fetch"))
			if err != nil {
				writeError(w, r, invalid("无效 auto_fetch"))
				return
			}
			in.AutoFetch = &v
		}
		out, err := e.Query(r.Context(), in)
		if err != nil {
			writeError(w, r, err)
			return
		}
		c.WriteJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("GET "+prefix+"/status", func(w http.ResponseWriter, r *http.Request) {
		out, err := e.Status(r.Context())
		if err != nil {
			writeError(w, r, err)
			return
		}
		c.WriteJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("DELETE "+prefix+"/klines", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		in := c.KlineDeleteQuery{}
		if q.Has("symbol") {
			v := q.Get("symbol")
			in.Symbol = &v
		}
		if q.Has("interval") {
			v := c.KlineInterval(q.Get("interval"))
			in.Interval = &v
		}
		count, err := e.Delete(r.Context(), in)
		if err != nil {
			writeError(w, r, err)
			return
		}
		c.WriteJSON(w, http.StatusOK, map[string]int64{"deleted": count})
	})
}
