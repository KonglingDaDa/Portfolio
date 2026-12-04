package server_test

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/marketdata"
	"portfolio/internal/server"
)

func TestMarketdataProductionLoopbackAndBackupExclusion(t *testing.T) {
	dir := t.TempDir()
	ledger, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer ledger.Close()
	_, err = ledger.Exec(`INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,closed_at,weekday,direction,total_qty,avg_entry_price,avg_exit_price,initial_stop_price,multiplier_snapshot,net_pnl) VALUES('replay','wb_default_live','MES','2026-06-01','2026-06-01T14:00:00Z','2026-06-01T14:02:00Z',1,'LONG','2','100','105','95','5','50')`)
	if err != nil {
		t.Fatal(err)
	}
	yahoo := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v8/finance/chart/MES=F" || r.URL.Query().Get("interval") != "1m" {
			t.Errorf("Yahoo request %s", r.URL)
		}
		_, _ = fmt.Fprint(w, `{"chart":{"error":null,"result":[{"timestamp":[1780322400,1780322460],"indicators":{"quote":[{"open":[100,105],"high":[130,115],"low":[80,95],"close":[105,110],"volume":[10,20]}]}}]}}`)
	}))
	defer yahoo.Close()
	router, cleanup, err := server.NewRouterWithMarketdataOptions(ledger, dir, marketdata.WithBaseURL(yahoo.URL))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cleanup != nil {
			if err := cleanup(); err != nil {
				t.Error(err)
			}
		}
	}()
	srv := httptest.NewServer(router)
	defer srv.Close()
	body, err := json.Marshal(c.KlineImportCSVRequest{Symbol: "MESZ6", Interval: "1m", CSV: "time,open,high,low,close,volume\n1780322400,100,110,90,105,12\n"})
	if err != nil {
		t.Fatal(err)
	}
	imported := decode[c.KlineImportCSVResult](t, exchange(t, srv, "POST", c.APIPrefix+"/marketdata/import-csv", string(body), nil, 200))
	if imported.Inserted != 1 || imported.Symbol != "MES" {
		t.Fatal(imported)
	}
	fetched := decode[c.KlineFetchResult](t, exchange(t, srv, "POST", c.APIPrefix+"/marketdata/fetch", `{"trade_id":"replay","interval":"1m"}`, nil, 200))
	if fetched.KeptCSV != 1 || fetched.Inserted != 1 {
		t.Fatal(fetched)
	}
	series := decode[c.KlineSeriesResponse](t, exchange(t, srv, "GET", c.APIPrefix+"/marketdata/klines?trade_id=replay&interval=1m", "", nil, 200))
	if len(series.Bars) != 2 || len(series.EMA20) != 2 || series.Bars[0].Low.String() != "90" {
		t.Fatal(series)
	}
	result := decode[c.ExcursionBackfillResult](t, exchange(t, srv, "POST", c.APIPrefix+"/marketdata/backfill-excursions", `{"trade_id":"replay"}`, nil, 200))
	if result.Updated != 1 || result.Items[0].MAER.String() != "2" || result.Items[0].MFER.String() != "3" {
		t.Fatal(result)
	}
	again := decode[c.ExcursionBackfillResult](t, exchange(t, srv, "POST", c.APIPrefix+"/marketdata/backfill-excursions", `{"trade_id":"replay"}`, nil, 200))
	if again.Updated != 0 || again.Skipped != 1 {
		t.Fatal(again)
	}
	status := decode[c.KlineStatus](t, exchange(t, srv, "GET", c.APIPrefix+"/marketdata/status", "", nil, 200))
	if status.TotalBars != 2 || status.DBSizeBytes == 0 {
		t.Fatal(status)
	}
	response, err := srv.Client().Get(srv.URL + c.APIPrefix + "/settings/backup")
	if err != nil {
		t.Fatal(err)
	}
	payload, readErr := io.ReadAll(response.Body)
	closeErr := response.Body.Close()
	if readErr != nil || closeErr != nil || response.StatusCode != 200 {
		t.Fatalf("backup %d %v %v", response.StatusCode, readErr, closeErr)
	}
	archive, err := zip.NewReader(bytes.NewReader(payload), int64(len(payload)))
	if err != nil {
		t.Fatal(err)
	}
	foundLedger := false
	for _, f := range archive.File {
		if strings.Contains(f.Name, "klines") || strings.Contains(f.Name, "search-fts") {
			t.Fatalf("derived cache in backup: %s", f.Name)
		}
		if f.Name == "ledger.db" {
			foundLedger = true
		}
	}
	if !foundLedger {
		t.Fatal("backup has no ledger")
	}
	exchange(t, srv, "GET", c.APIPrefix+"/marketdata/klines?symbol=MES&interval=wrong", "", nil, 400)
	exchange(t, srv, "POST", c.APIPrefix+"/marketdata/import-csv", `{"symbol":"MES","interval":"1m","csv":"bad","unknown":true}`, nil, 400)
	exchange(t, srv, "DELETE", c.APIPrefix+"/marketdata/klines?symbol=MES&interval=1m", "", nil, 200)
	status = decode[c.KlineStatus](t, exchange(t, srv, "GET", c.APIPrefix+"/marketdata/status", "", nil, 200))
	if status.TotalBars != 0 {
		t.Fatal(status)
	}
	srv.Close()
	if err := cleanup(); err != nil {
		t.Fatal(err)
	}
	cleanup = nil
	// Windows refuses renaming/removing an open SQLite file.
	if err := os.Rename(filepath.Join(dir, "klines.db"), filepath.Join(dir, "closed-klines.db")); err != nil {
		t.Fatal(err)
	}
}
