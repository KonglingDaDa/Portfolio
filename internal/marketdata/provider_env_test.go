package marketdata

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	c "portfolio/internal/contracts"
)

func TestYahooEnvironmentLoopbackPolicy(t *testing.T) {
	for _, tc := range []struct {
		url     string
		allowed bool
	}{
		{"http://127.0.0.1:8123", true},
		{"http://localhost:8123/fixtures/", true},
		{"", false},
		{"https://example.com", false},
		{"http://192.168.1.1:8123", false},
		{"http://127.0.0.2:8123", false},
		{"https://127.0.0.1:8123", false},
		{"http://localhost", false},
		{"http://localhost:0", false},
		{"http://localhost:65536", false},
		{"http://localhost:bad", false},
		{"http://localhost:8123" + "@example.invalid", false},
		{"http://127.0.0.1:8123" + "@example.invalid:80", false},
		{"http://localhost:8123.evil.example", false},
		{"http://127.0.0.1:8123?target=elsewhere", false},
		{"http://localhost:8123#fragment", false},
		{"http://localhost:8123/%ZZ", false},
	} {
		t.Run(tc.url, func(t *testing.T) {
			t.Setenv("PORTFOLIO_YAHOO_CHART_URL", tc.url)
			e, err := New(nil, "")
			if err != nil {
				t.Fatal(err)
			}
			defer e.Close()
			want := defaultYahooURL
			if tc.allowed {
				want = strings.TrimRight(tc.url, "/")
			}
			if got := e.provider.(*yahoo).base; got != want {
				t.Fatalf("source=%q, want %q", got, want)
			}
		})
	}
}

func TestYahooEnvironmentRoundTripAndOptionPriority(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v8/finance/chart/MES=F" {
			t.Errorf("path %s", r.URL.Path)
		}
		_, _ = fmt.Fprint(w, `{"chart":{"error":null,"result":[{"timestamp":[1780322400],"indicators":{"quote":[{"open":[100],"high":[110],"low":[90],"close":[105],"volume":[12]}]}}]}}`)
	}))
	defer upstream.Close()
	t.Setenv("PORTFOLIO_YAHOO_CHART_URL", upstream.URL)
	e, err := New(nil, "")
	if err != nil {
		t.Fatal(err)
	}
	defer e.Close()
	from, to := time.Unix(1780322400, 0), time.Unix(1780322460, 0)
	got, err := e.Fetch(context.Background(), c.KlineFetchRequest{Symbol: "MES", Interval: "1m", FromTime: &from, ToTime: &to})
	if err != nil || got.Inserted != 1 || calls.Load() != 1 {
		t.Fatalf("environment fetch %+v %v calls=%d", got, err, calls.Load())
	}
	explicit, err := New(nil, "", WithBaseURL("https://explicit.example"))
	if err != nil {
		t.Fatal(err)
	}
	defer explicit.Close()
	if got := explicit.provider.(*yahoo).base; got != "https://explicit.example" {
		t.Fatalf("explicit BaseURL lost priority: %s", got)
	}
	var providerCalls atomic.Int32
	custom := providerFunc(func(context.Context, string, c.KlineInterval, time.Time, time.Time) ([]c.KlineBar, error) {
		providerCalls.Add(1)
		return nil, nil
	})
	injected, err := New(nil, "", WithProvider(custom))
	if err != nil {
		t.Fatal(err)
	}
	defer injected.Close()
	if _, err := injected.Fetch(context.Background(), c.KlineFetchRequest{Symbol: "MES", Interval: "1m", FromTime: &from, ToTime: &to}); err != nil {
		t.Fatal(err)
	}
	if providerCalls.Load() != 1 || calls.Load() != 1 {
		t.Fatal("environment replaced explicit Provider")
	}
}
