package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/settings/playbookconfig"
)

func saveTestPlaybook(t *testing.T, s service, p c.TradingPlaybook) {
	t.Helper()
	raw, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.database.Exec("INSERT INTO app_settings(key,value_json) VALUES('trading_playbook',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", string(raw)); err != nil {
		t.Fatal(err)
	}
}

func TestPlaybookPromptBlankDisabledAndConfigured(t *testing.T) {
	s := isolatedAI(t)
	const base = "review only"
	for _, zen := range []bool{false, true} {
		setZen(t, s, zen)
		got, err := s.playbookPrompt(context.Background(), base)
		if err != nil || got != base {
			t.Fatal("default must not inject", got, err)
		}
	}
	p := playbookconfig.Default()
	p.CoreLogic = " \n\t "
	saveTestPlaybook(t, s, p)
	got, err := s.playbookPrompt(context.Background(), base)
	if err != nil || got != base {
		t.Fatal("blank must not inject", got, err)
	}
	p.CoreLogic = "顺势回踩入场，破结构止损"
	p.ReviewFocus = "区分计划内正常止损与冲动开仓"
	p.Enabled = false
	saveTestPlaybook(t, s, p)
	got, err = s.playbookPrompt(context.Background(), base)
	if err != nil || got != base {
		t.Fatal("disabled must not inject", got, err)
	}
	p.Enabled = true
	saveTestPlaybook(t, s, p)
	got, err = s.playbookPrompt(context.Background(), base)
	if err != nil || !strings.HasPrefix(got, base) || !strings.Contains(got, playbookOpenTag) || !strings.Contains(got, p.CoreLogic) || !strings.Contains(got, p.ReviewFocus) {
		t.Fatal("configured prompt missing content", got, err)
	}
}

func TestPlaybookZenRedactsEveryFieldWithoutMutatingSettings(t *testing.T) {
	p := playbookconfig.Default()
	p.Name = "账户 12345.67"
	p.ChartPlatform = "图表 87654"
	p.PrimarySymbols = c.List[string]{"MES", "CODE12345"}
	p.CoreLogic = "余额 500，0.62，-0.272，0.382，25.25. 1:2 2% 1.5R 5m EMA20"
	p.ReviewFocus = "1. 记录 2 单，limit 25. $903.75 100U 2U"
	p.CustomSetupTags = c.List[string]{"回踩 2111.25"}
	p.CustomMistakeTags = c.List[string]{"冲动 76543"}
	s := isolatedAI(t)
	saveTestPlaybook(t, s, p)
	setZen(t, s, true)
	prompt, err := s.playbookPrompt(context.Background(), "review only")
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"12345", "87654", "500", "0.62", "-0.272", "0.382", "25.25", "limit 25", "903.75", "100U", "2U", "2111.25", "76543"} {
		if strings.Contains(prompt, secret) {
			t.Errorf("secret %s leaked: %s", secret, prompt)
		}
	}
	for _, token := range []string{"1:2", "2%", "1.5R", "5m", "EMA20", "1. 记录 2 单", "MES"} {
		if !strings.Contains(prompt, token) {
			t.Errorf("technical/count token lost: %s", token)
		}
	}
	before, _ := json.Marshal(p)
	redactPlaybookForZen(p)
	after, _ := json.Marshal(p)
	stored, err := playbookconfig.Read(context.Background(), s.database)
	storedJSON, _ := json.Marshal(stored)
	if err != nil || string(before) != string(after) || string(before) != string(storedJSON) {
		t.Fatal("redaction mutated settings", err)
	}
}

func TestPlaybookZenUpgradeOnCompatibilityRetryStaysLatched(t *testing.T) {
	s := isolatedAI(t)
	p := playbookconfig.Default()
	p.Name = "账户 12345.67"
	p.ChartPlatform = "图表 87654"
	p.PrimarySymbols = c.List[string]{"CODE45678"}
	p.CoreLogic = "1. 记录账户本金 12345.67，限额 500，100U 固损 2U，limit 25. limit 25.67 capital 25.25. 日损 2 单"
	p.ReviewFocus = "1:2 2% 1.5R 5m/15m/1H/4H EMA20 $12345.67 87654 USD"
	p.CustomSetupTags = c.List[string]{"回踩 56789"}
	p.CustomMistakeTags = c.List[string]{"冲动 67890"}
	saveTestPlaybook(t, s, p)
	setZen(t, s, false)
	ctx := withTaskPrivacy(context.Background())
	prompt, err := s.playbookPrompt(ctx, "review only")
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		call := calls.Add(1)
		data, _ := io.ReadAll(r.Body)
		if call == 1 {
			if !strings.Contains(string(data), "12345.67") {
				t.Error("initial normal prompt unexpectedly redacted")
			}
			setZen(t, s, true)
			w.WriteHeader(400)
			fmt.Fprint(w, `{"error":"response_format unsupported"}`)
			return
		}
		for _, secret := range []string{"12345.67", "87654", "45678", "56789", "67890", "500", "100U", "2U", "limit 25.", "25.67", "25.25", "903.75", "2111.25"} {
			if strings.Contains(string(data), secret) {
				t.Errorf("leak %s in %s", secret, data)
			}
		}
		for _, token := range []string{"1. 记录", "1:2", "2%", "1.5R", "5m/15m/1H/4H", "EMA20", "2 单"} {
			if !strings.Contains(string(data), token) {
				t.Errorf("token lost %s in %s", token, data)
			}
		}
		setZen(t, s, false)
		completion(w, `{"ok":true}`)
	}))
	defer server.Close()
	provider := configMain(t, s, server.URL, "fixture")
	for i := 0; i < 2; i++ {
		if _, err = s.complete(ctx, provider, prompt, `{"notes":"903.75 at 2111.25","net_pnl":"903.75"}`, true, 0); err != nil {
			t.Fatal(err)
		}
	}
	if calls.Load() != 3 {
		t.Fatal("retry and subsequent latched call not covered", calls.Load())
	}
	if zen, err := s.zenMode(ctx); err != nil || !zen {
		t.Fatal("privacy did not stay latched", zen, err)
	}
}
