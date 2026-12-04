package settings

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/settings/playbookconfig"
)

func TestTradingPlaybookBackupRoundTrip(t *testing.T) {
	_, _, source := testLedger(t)
	p := playbookconfig.Default()
	p.Name = "复盘规则"
	p.CoreLogic = "顺势回踩入场，破结构止损"
	p.ReviewFocus = "区分计划内正常止损与冲动开仓"
	p.CustomSetupTags = c.List[string]{"回踩"}
	raw, _ := json.Marshal(p)
	exchange(t, source, "PUT", "/settings/trading-playbook", string(raw), 200)
	archive := download(t, source)
	_, target, mux := testLedger(t)
	upload(t, mux, "/settings/backup/restore", "playbook.zip", archive, 200)
	got, err := ReadTradingPlaybook(context.Background(), target)
	if err != nil || !reflect.DeepEqual(got, p) {
		t.Fatal(got, err)
	}
}

func TestTradingPlaybookHTTPAndValidation(t *testing.T) {
	_, db, mux := testLedger(t)
	path := "/settings/trading-playbook"
	raw := exchange(t, mux, "GET", path, "", 200)
	var p c.TradingPlaybook
	if err := json.Unmarshal(raw, &p); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(p, playbookconfig.Default()) || playbookconfig.HasContent(p) {
		t.Fatalf("default %+v", p)
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM app_settings WHERE key='trading_playbook'").Scan(&count); err != nil || count != 0 {
		t.Fatal("default read wrote the database", err)
	}
	p.Name = "  复盘规则  "
	p.PrimarySymbols = c.List[string]{" mes ", "MES", "MNQ", "BRK.B", "BTC/USD", "ES=F", "CME:NQ", "ABC_DEF", "ABC-DEF"}
	p.CustomSetupTags = c.List[string]{" 回踩 ", "回踩", strings.Repeat("中", 64)}
	p.CustomMistakeTags = nil
	encoded, _ := json.Marshal(p)
	raw = exchange(t, mux, "PUT", path, string(encoded), 200)
	if err := json.Unmarshal(raw, &p); err != nil {
		t.Fatal(err)
	}
	if len(p.PrimarySymbols) != 8 || p.PrimarySymbols[0] != "MES" || len(p.CustomSetupTags) != 2 || p.CustomMistakeTags == nil || p.Name != "复盘规则" {
		t.Fatal("normalization", string(raw))
	}
	if got := exchange(t, mux, "GET", path, "", 200); string(got) != string(raw) {
		t.Fatal("saved document differs")
	}
	cases := map[string]func(*c.TradingPlaybook){
		"name bytes":         func(p *c.TradingPlaybook) { p.Name = strings.Repeat("中", 86) },
		"platform bytes":     func(p *c.TradingPlaybook) { p.ChartPlatform = strings.Repeat("x", 257) },
		"core bytes":         func(p *c.TradingPlaybook) { p.CoreLogic = strings.Repeat("x", (64<<10)+1) },
		"focus bytes":        func(p *c.TradingPlaybook) { p.ReviewFocus = strings.Repeat("x", (32<<10)+1) },
		"tag runes":          func(p *c.TradingPlaybook) { p.CustomSetupTags = c.List[string]{strings.Repeat("中", 65)} },
		"empty tag":          func(p *c.TradingPlaybook) { p.CustomMistakeTags = c.List[string]{" "} },
		"control tag":        func(p *c.TradingPlaybook) { p.CustomSetupTags = c.List[string]{"回\n踩"} },
		"edge control tag":   func(p *c.TradingPlaybook) { p.CustomMistakeTags = c.List[string]{"\t回踩"} },
		"symbol prose":       func(p *c.TradingPlaybook) { p.PrimarySymbols = c.List[string]{"MES 每笔500"} },
		"symbol cjk":         func(p *c.TradingPlaybook) { p.PrimarySymbols = c.List[string]{"账户12345.67"} },
		"symbol empty":       func(p *c.TradingPlaybook) { p.PrimarySymbols = c.List[string]{" "} },
		"symbol punctuation": func(p *c.TradingPlaybook) { p.PrimarySymbols = c.List[string]{"$MES"} },
		"symbol length":      func(p *c.TradingPlaybook) { p.PrimarySymbols = c.List[string]{strings.Repeat("A", 25)} },
		"symbol count":       func(p *c.TradingPlaybook) { p.PrimarySymbols = make(c.List[string], 65) },
		"setup count":        func(p *c.TradingPlaybook) { p.CustomSetupTags = make(c.List[string], 65) },
		"mistake count":      func(p *c.TradingPlaybook) { p.CustomMistakeTags = make(c.List[string], 65) },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			bad := playbookconfig.Default()
			mutate(&bad)
			data, _ := json.Marshal(bad)
			exchange(t, mux, "PUT", path, string(data), 400)
		})
	}
	for _, body := range []string{"null", `{"unknown":true}`, string(encoded) + " {}"} {
		exchange(t, mux, "PUT", path, body, 400)
	}
	exchange(t, mux, "POST", path+"/preset", `{}`, 404)
	// Exact byte boundaries remain writable together, including multibyte tags.
	p.Name = strings.Repeat("x", 256)
	p.ChartPlatform = strings.Repeat("x", 256)
	p.CoreLogic = strings.Repeat("<", 64<<10)
	p.ReviewFocus = strings.Repeat(">", 32<<10)
	encoded, _ = json.Marshal(p)
	exchange(t, mux, "PUT", path, string(encoded), 200)
	if _, err := db.Exec("UPDATE app_settings SET value_json='null' WHERE key='trading_playbook'"); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadTradingPlaybook(context.Background(), db); err == nil {
		t.Fatal("corrupt stored configuration silently accepted")
	}
}

func TestTradingPlaybookHasContent(t *testing.T) {
	for _, mutate := range []func(*c.TradingPlaybook){
		func(p *c.TradingPlaybook) { p.Name = "规则" },
		func(p *c.TradingPlaybook) { p.ChartPlatform = "图表" },
		func(p *c.TradingPlaybook) { p.CoreLogic = "顺势回踩入场，破结构止损" },
		func(p *c.TradingPlaybook) { p.ReviewFocus = "区分计划内正常止损与冲动开仓" },
		func(p *c.TradingPlaybook) { p.PrimarySymbols = c.List[string]{"MES"} },
		func(p *c.TradingPlaybook) { p.CustomSetupTags = c.List[string]{"回踩"} },
		func(p *c.TradingPlaybook) { p.CustomMistakeTags = c.List[string]{"冲动"} },
	} {
		p := playbookconfig.Default()
		mutate(&p)
		if !playbookconfig.HasContent(p) {
			t.Fatal("content ignored", p)
		}
	}
	p := playbookconfig.Default()
	p.Name, p.ChartPlatform, p.CoreLogic, p.ReviewFocus = " ", "\t", "\n", "　"
	if playbookconfig.HasContent(p) {
		t.Fatal("whitespace is not content")
	}
}
