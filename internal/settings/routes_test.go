package settings

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"portfolio/internal/attachments"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

func testLedger(t *testing.T) (dir string, database *sql.DB, mux *http.ServeMux) {
	t.Helper()
	dir = t.TempDir()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := database.Close(); err != nil {
			t.Error(err)
		}
	})
	mux = http.NewServeMux()
	RegisterRoutes(mux, database, dir)
	attachments.RegisterRoutes(mux, database, dir)
	return
}

func TestInstrumentRulesAndPrefs(t *testing.T) {
	_, database, mux := testLedger(t)
	const url = "/settings/instruments"
	const instrument = `{"symbol":"CL","name":"Crude Oil","asset_class":"FUTURES","root_symbol":"CL","multiplier":"1000","tick_size":"0.01","default_fee_per_unit":"2.50","currency":"USD","is_active":true}`
	payload := exchange(t, mux, "POST", url, instrument, 201)
	created := decode[c.Instrument](t, payload)
	if created.Symbol != "CL" || created.CreatedAt.IsZero() || created.Multiplier.String() != "1000" {
		t.Fatalf("created: %+v", created)
	}
	exchange(t, mux, "POST", url, instrument, 409)
	for _, bad := range []string{
		strings.Replace(instrument, `"2.50"`, `"-0.01"`, 1), strings.Replace(instrument, `"0.01"`, `"0"`, 1), strings.Replace(instrument, `"1000"`, `"1e3"`, 1),
		strings.Replace(instrument, `"1000"`, `1000`, 1), strings.Replace(instrument, `"FUTURES"`, `"INVALID"`, 1), strings.Replace(instrument, `"default_fee_per_unit":"2.50",`, "", 1),
	} {
		exchange(t, mux, "POST", url, bad, 400)
	}
	exchange(t, mux, "PUT", url+"/OTHER", instrument, 400)
	execSQL(t, database, `INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl) VALUES ('trade','wb_default_live','CL','2026-06-01','2026-06-01T01:00:00Z',1,'LONG','1000','5')`)
	execSQL(t, database, `INSERT INTO stock_activities(id,account_id,symbol,activity_type,occurred_at,net_amount) VALUES ('activity','acc_us_main','AAPL','BUY','2026-06-01T01:00:00Z','-42')`)
	for _, symbol := range []string{"CL", "AAPL"} {
		if body := string(exchange(t, mux, "DELETE", url+"/"+symbol, "", 409)); !strings.Contains(body, "is_active=false") {
			t.Fatalf("missing guidance: %s", body)
		}
	}
	edited := decode[c.Instrument](t, exchange(t, mux, "PUT", url+"/CL", strings.NewReplacer(`"1000"`, `"2000"`, "true", "false").Replace(instrument), 200))
	if edited.Multiplier.String() != "2000" || edited.CreatedAt != created.CreatedAt || edited.IsActive {
		t.Fatalf("edited: %+v", edited)
	}
	var saved string
	if err := database.QueryRow("SELECT multiplier_snapshot FROM trades WHERE id='trade'").Scan(&saved); err != nil || saved != "1000" {
		t.Fatalf("trade snapshot changed: %q %v", saved, err)
	}
	exchange(t, mux, "DELETE", url+"/ES", "", 204)
	exchange(t, mux, "DELETE", url+"/ES", "", 404)
	const rules = "/settings/red-lines"
	original := string(exchange(t, mux, "GET", rules, "", 200))
	updated := strings.Replace(original, `"threshold":"5"`, `"threshold":"6"`, 1)
	if got := decode[c.RedLines](t, exchange(t, mux, "PUT", rules, updated, 200)); got.MaxDailyTrades.Threshold.String() != "6" {
		t.Fatalf("updated: %+v", got)
	}
	for _, bad := range []string{
		strings.Replace(updated, `"threshold":"6"`, `"threshold":"6.1"`, 1), strings.Replace(updated, `"threshold":"50"`, `"threshold":"101"`, 1),
		strings.Replace(updated, `"threshold":"300"`, `"threshold":"0"`, 1), strings.Replace(updated, `"threshold":"10"`, `"unexpected":"10"`, 1),
		`{"max_daily_loss":{"enabled":true,"threshold":"10"}}`, `null`,
	} {
		exchange(t, mux, "PUT", rules, bad, 400)
	}
	if got := string(exchange(t, mux, "GET", rules, "", 200)); got != updated {
		t.Fatalf("invalid update wrote data: %s", got)
	}
	const prefs = "/settings/app-prefs"
	if v := decode[c.AppPrefs](t, exchange(t, mux, "PATCH", prefs, `{"theme":"light","zen_mode":true}`, 200)); v.Theme != c.ThemeLight || !v.ShowStocksSection || !v.ZenMode {
		t.Fatalf("patch: %+v", v)
	}
	exchange(t, mux, "PATCH", prefs, `{"unit":"DECIMAL"}`, 400)
	exchange(t, mux, "PATCH", prefs, `{"theme":"light","invalid":true}`, 400)
}

func TestStockPrefsDefaultsValidationAndPersistence(t *testing.T) {
	_, _, m := testLedger(t)
	const path = "/settings/stock-prefs"
	defaults := decode[c.StockPrefs](t, exchange(t, m, "GET", path, "", 200))
	if defaults.Benchmark != "SPY" || defaults.ConcentrationPct == nil || defaults.ConcentrationPct.String() != "15" || defaults.ETFConcentrationPct == nil || defaults.ETFConcentrationPct.String() != "40" || defaults.RiskFreePct.String() != "4" {
		t.Fatalf("stock defaults: %+v", defaults)
	}
	const valid = `{"concentration_pct":"25","etf_concentration_pct":null,"stop_alert_pct":"7","target_alert_pct":"4","cash_band_low_pct":"12","cash_band_high_pct":"30","benchmark":"QQQ","risk_free_pct":"3.5"}`
	got := exchange(t, m, "PUT", path, valid, 200)
	settings := decode[c.StockPrefs](t, got)
	if settings.ETFConcentrationPct != nil || settings.Benchmark != "QQQ" || settings.CashBandLowPct.String() != "12" || settings.RiskFreePct.String() != "3.5" {
		t.Fatalf("settings = %+v", settings)
	}
	for _, bad := range []string{
		"null",
		strings.Replace(valid, `"25"`, `"101"`, 1),
		strings.Replace(valid, `"30"`, `"11"`, 1),
		strings.Replace(valid, "QQQ", "VTI", 1),
		strings.Replace(valid, `"3.5"`, "null", 1),
		strings.Replace(valid, `"stop_alert_pct"`, `"unexpected"`, 1),
	} {
		exchange(t, m, "PUT", path, bad, 400)
		if _, err := DecodeStockPrefs([]byte(bad)); err == nil {
			t.Fatalf("stored settings accepted %s", bad)
		}
	}
	if after := exchange(t, m, "GET", path, "", 200); !bytes.Equal(after, got) {
		t.Fatalf("invalid update wrote data: %s", after)
	}
}

func TestPatternCardAttachmentAndCRUD(t *testing.T) {
	_, _, mux := testLedger(t)
	const url = "/settings/pattern-cards"
	exchange(t, mux, "POST", url, `{"title":"Wedge","attachment_id":"absent"}`, 400)
	exchange(t, mux, "POST", url, `{"title":"   "}`, 400)
	a := decode[c.Attachment](t, upload(t, mux, "/attachments", "image.png", testPNG(t, 0xff), 201).Body.Bytes())
	body := `{"title":"Wedge","is_book_explicit":true,"print_page":"7","pdf_page":"27","attachment_id":"` + a.ID + `"}`
	v := decode[c.PatternCard](t, exchange(t, mux, "POST", url, body, 201))
	if v.AttachmentID == nil || *v.AttachmentID != a.ID || !v.IsBookExplicit || v.PrintPage != "7" || v.PDFPage != "27" || v.ID == "" || v.CreatedAt.IsZero() {
		t.Fatalf("bad card: %+v", v)
	}
	if list := decode[[]c.PatternCard](t, exchange(t, mux, "GET", url, "", 200)); len(list) != 1 || list[0].ID != v.ID {
		t.Fatalf("invalid list: %+v", list)
	}
	path := url + "/" + v.ID
	updated := decode[c.PatternCard](t, exchange(t, mux, "PUT", path, `{"title":"Second Entry","attachment_id":null}`, 200))
	if updated.Title != "Second Entry" || updated.ID != v.ID || updated.AttachmentID != nil || updated.CreatedAt != v.CreatedAt {
		t.Fatalf("bad update: %+v", updated)
	}
	exchange(t, mux, "DELETE", path, "", 204)
	exchange(t, mux, "DELETE", path, "", 404)
	exchange(t, mux, "PUT", path, `{"title":"Wedge"}`, 404)
	if body := string(exchange(t, mux, "GET", url, "", 200)); body != "[]" {
		t.Fatalf("empty list encoded as %s", body)
	}
}

func exchange(t *testing.T, h http.Handler, method, path, body string, status int) []byte {
	t.Helper()
	req := httptest.NewRequest(method, c.APIPrefix+path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	got := httptest.NewRecorder()
	h.ServeHTTP(got, req)
	if got.Code != status {
		t.Fatalf("%s %s: got %d want %d: %s", method, path, got.Code, status, got.Body)
	}
	return got.Body.Bytes()
}
func decode[T any](t *testing.T, raw []byte) (out T) {
	t.Helper()
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}
func execSQL(t *testing.T, database *sql.DB, sql string, args ...any) {
	t.Helper()
	if _, err := database.Exec(sql, args...); err != nil {
		t.Fatal(err)
	}
}
func upload(t *testing.T, h http.Handler, path, name string, data []byte, status int) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	part, err := form.CreateFormFile("file", name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(data); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", c.APIPrefix+path, &buf)
	req.Header.Set("Content-Type", form.FormDataContentType())
	got := httptest.NewRecorder()
	h.ServeHTTP(got, req)
	if got.Code != status {
		t.Fatalf("POST %s: got %d want %d: %s", path, got.Code, status, got.Body)
	}
	return got
}
