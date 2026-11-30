package server_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/server"
)

func newLedgerServer(t *testing.T) *httptest.Server {
	t.Helper()
	dir := t.TempDir()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := database.Close(); err != nil {
			t.Error(err)
		}
	})
	srv := httptest.NewServer(server.NewRouter(database, dir))
	t.Cleanup(srv.Close)
	return srv
}

func exchange(t *testing.T, srv *httptest.Server, method, path, body string, headers map[string]string, want int) []byte {
	t.Helper()
	req, err := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		if k == "Host" {
			req.Host = v
		} else {
			req.Header.Set(k, v)
		}
	}
	response, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	payload, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != want {
		t.Fatalf("%s %s: want %d, got %d: %s", method, path, want, response.StatusCode, payload)
	}
	if !strings.HasPrefix(response.Header.Get("Content-Type"), "application/json") || !json.Valid(payload) {
		t.Fatalf("invalid JSON response for %s %s: %s", method, path, payload)
	}
	return payload
}

func decode[T any](t *testing.T, payload []byte) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(payload, &value); err != nil {
		t.Fatalf("unmarshal %s: %v", payload, err)
	}
	return value
}

func TestFoundationLoopback(t *testing.T) {
	srv := newLedgerServer(t)
	get := func(path string) []byte { return exchange(t, srv, http.MethodGet, c.APIPrefix+path, "", nil, 200) }
	health := decode[c.Health](t, get("/health"))
	if health.Status != "ok" || health.APIVersion != 1 {
		t.Fatalf("health: %+v", health)
	}
	instruments := decode[[]c.Instrument](t, get("/settings/instruments"))
	if len(instruments) != 10 {
		t.Fatalf("instruments: %d", len(instruments))
	}
	for _, i := range instruments {
		if i.Symbol == "GC" && (i.Multiplier.String() != "100" || i.DefaultFeePerUnit.String() != "2.5") {
			t.Fatalf("GC: %+v", i)
		}
	}
	rules := decode[c.RedLines](t, get("/settings/red-lines"))
	if !rules.MaxDailyLoss.Enabled || rules.MaxDailyLoss.Threshold.String() != "500" {
		t.Fatalf("rules: %+v", rules)
	}
	workbooks := decode[[]c.Workbook](t, get("/journal/workbooks"))
	if len(workbooks) != 1 || workbooks[0].ID != "wb_default_live" || !workbooks[0].IncludeInStats {
		t.Fatalf("workbooks: %+v", workbooks)
	}
	accounts := decode[[]c.StockAccount](t, get("/stocks/accounts"))
	if len(accounts) != 1 || accounts[0].ID != "acc_us_main" {
		t.Fatalf("accounts: %+v", accounts)
	}
	for _, path := range []string{"/settings/pattern-cards", "/intraday/import-batches", "/analytics/last-r", "/analytics/mae-mfe", "/stocks/holdings", "/stocks/import-batches"} {
		if body := string(get(path)); body != "[]" {
			t.Errorf("%s: expected []; got %s", path, body)
		}
	}
	for _, path := range []string{"/settings/ai", "/intraday/trades", "/analytics/overview?unit=R", "/analytics/calendar?month=2026-11", "/analytics/cross-matrix?x=SESSION&y=MARKET_CYCLE", "/analytics/tilt", "/journal/workbooks/wb_default_live/trades", "/journal/workbooks/wb_default_live/days/2026-11-30", "/stocks/activities", "/stocks/overview", "/stocks/performance"} {
		get(path)
	}
}

func TestPrefsRoundTripAndExplicitFailures(t *testing.T) {
	srv := newLedgerServer(t)
	const path = c.APIPrefix + "/settings/app-prefs"
	read := func() c.AppPrefs { return decode[c.AppPrefs](t, exchange(t, srv, http.MethodGet, path, "", nil, 200)) }
	want := c.AppPrefs{Theme: c.ThemeDark, Unit: c.UnitUSD, ShowStocksSection: true}
	if got := read(); got != want {
		t.Fatalf("initial prefs: %+v", got)
	}
	want = c.AppPrefs{Theme: c.ThemeLight, Unit: c.UnitR, ZenMode: true}
	body := exchange(t, srv, http.MethodPatch, path, `{"theme":"light","unit":"R","show_stocks_section":false,"zen_mode":true}`, map[string]string{"Origin": srv.URL, "Sec-Fetch-Site": "same-origin"}, 200)
	if got := decode[c.AppPrefs](t, body); got != want {
		t.Fatalf("patched prefs: %+v", got)
	}
	for _, tc := range []struct {
		method, path, body string
		headers            map[string]string
		status             int
		code               c.ErrorCode
	}{
		{http.MethodPatch, path, `{"theme":"invalid"}`, nil, 400, c.CodeInvalidRequest},
		{http.MethodPatch, path, `{"theme":"dark"}`, map[string]string{"Origin": "http://invalid.example", "Sec-Fetch-Site": "cross-site"}, 403, c.CodeForbidden},
		{http.MethodPatch, path, `{"theme":"dark"}`, map[string]string{"Origin": "http://invalid.example"}, 403, c.CodeForbidden},
		{http.MethodGet, path, "", map[string]string{"Host": "invalid.example"}, 403, c.CodeForbidden},
		{http.MethodGet, c.APIPrefix + "/not-a-route", "", nil, 404, c.CodeNotFound},
		{http.MethodPut, path, "", nil, 405, c.CodeMethodNotAllowed},
		{http.MethodGet, c.APIPrefix + "/attachments/missing", "", nil, 404, c.CodeNotFound},
		{http.MethodPost, c.APIPrefix + "/ai/translate", `{"english_text":"Example"}`, nil, 501, c.CodeNotImplemented},
		{http.MethodPost, c.APIPrefix + "/export", `{"format":"NOTION","scope":"WORKBOOK","workbook_id":"wb_default_live"}`, nil, 501, c.CodeNotImplemented},
	} {
		data := exchange(t, srv, tc.method, tc.path, tc.body, tc.headers, tc.status)
		if got := decode[c.ErrorResponse](t, data); got.Error.Code != tc.code {
			t.Errorf("%s %s: %+v", tc.method, tc.path, got)
		}
	}
	exchange(t, srv, http.MethodGet, path, "", map[string]string{"Host": "127.0.0.3:8791"}, 200)
	if got := read(); got != want {
		t.Fatalf("persisted prefs: %+v", got)
	}
}
