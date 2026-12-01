package aicoach

import (
	"strings"
	"testing"
	"time"

	"github.com/shopspring/decimal"
)

func dec(s string) decimal.Decimal {
	d, err := decimal.NewFromString(s)
	if err != nil {
		panic(err)
	}
	return d
}

func decPtr(s string) *decimal.Decimal {
	d := dec(s)
	return &d
}

func TestZenMode_ZeroDollarPriceAndQtyLeakage(t *testing.T) {
	t.Parallel()

	open1 := time.Date(2026, 11, 25, 15, 11, 0, 0, time.UTC) // 10:11 ET
	close1 := open1.Add(9*time.Minute + 48*time.Second)
	open2 := close1.Add(12 * time.Second) // <60s impulsive reversal!
	close2 := open2.Add(3 * time.Minute)

	in := DayEvidenceInput{
		WorkbookID:        "wb_live",
		TradingDay:        "2026-11-25",
		ZenMode:           true,
		NetPnL:            dec("507.50"),
		RealizedR:         decPtr("1.02"),
		WinRatePct:        decPtr("50.0"),
		DeepestNetLoss:    dec("-697.50"),
		ComplianceRatePct: decPtr("50.0"),
		SuggestedGrade:    "F",
		RedLines: []RedLineEvidenceInput{
			{Key: "max_daily_loss", Enabled: true, UnitKind: "money", Threshold: dec("500"), Actual: dec("697.50"), RatioPct: decPtr("139.5"), Status: "BREACHED", TradeIDs: []string{"tr_2"}},
			{Key: "max_single_loss", Enabled: true, UnitKind: "money", Threshold: dec("350"), Actual: dec("697.50"), RatioPct: decPtr("199.3"), Status: "BREACHED", TradeIDs: []string{"tr_2"}},
			{Key: "max_position_qty", Enabled: true, UnitKind: "qty", Threshold: dec("10"), Actual: dec("8"), RatioPct: decPtr("80.0"), Status: "WARNING"},
			{Key: "max_daily_trades", Enabled: true, UnitKind: "count", Threshold: dec("5"), Actual: dec("2"), RatioPct: decPtr("40.0"), Status: "OK"},
		},
		Trades: []TradeEvidenceInput{
			{
				ID:                 "tr_1",
				Symbol:             "MES",
				Direction:          "SHORT",
				TradeStyle:         "SWING",
				OpenedAt:           open1,
				ClosedAt:           &close1,
				TotalQty:           decPtr("8"),
				MultiplierSnapshot: dec("5"),
				AvgEntryPrice:      decPtr("7045.75"),
				AvgExitPrice:       decPtr("7015.63"),
				InitialStopPrice:   decPtr("7070.00"),
				NetPnL:             dec("1205.00"),
				GrossPnL:           decPtr("1218.60"),
				TotalFees:          dec("13.60"),
				RealizedR:          decPtr("1.71"),
				MAER:               decPtr("0.48"),
				MFER:               decPtr("1.71"),
				PlanAdherence:      "PARTIAL",
				Grade:              "B",
				NotesMD:            "早盘做空 2 → 8 手，入场均价 7,045.75，赚了 +$1,205（超出 $350 红线，接近 500美元上限），上次 ⟦$:+903.75⟧。\n\n<!-- entry-checklist -->\n- [x] 已确认 Always-In",
				Executions: []LegInput{
					{ID: "l1", ExecutedAt: open1, Action: "SELL", Qty: dec("2"), Price: dec("7042.00")},
					{ID: "l2", ExecutedAt: open1.Add(6 * time.Second), Action: "SELL", Qty: dec("6"), Price: dec("7047.00")}, // Averaging into loser on short!
					{ID: "l3", ExecutedAt: close1, Action: "BUY", Qty: dec("8"), Price: dec("7015.63")},
				},
			},
			{
				ID:                 "tr_2",
				Symbol:             "MES",
				Direction:          "LONG",
				TradeStyle:         "SCALP",
				OpenedAt:           open2,
				ClosedAt:           &close2,
				TotalQty:           decPtr("4"),
				MultiplierSnapshot: dec("5"),
				AvgEntryPrice:      decPtr("7020.25"),
				AvgExitPrice:       decPtr("6985.38"),
				InitialStopPrice:   decPtr("7010.00"),
				NetPnL:             dec("-697.50"),
				TotalFees:          dec("6.80"),
				RealizedR:          decPtr("-0.69"),
				MAER:               decPtr("1.35"),
				MFER:               decPtr("0.15"),
				PlanAdherence:      "OFF_PLAN",
				Grade:              "F",
			},
		},
		Recent5Days: []RecentDayRollup{
			{TradingDay: "2026-11-24", Grade: "F", TradeCount: 9, NetPnL: dec("360.00"), RealizedR: decPtr("0.14"), WinRatePct: decPtr("44.4")},
		},
		RecentLessons14D: []RecentLessonCommitment{
			{TradingDay: "2026-11-20", Title: "严禁亏损加仓与秒反手", Action: "平仓后必须等 60s 以上且单笔不超 $350 / 8手"},
		},
	}

	prep, err := BuildDayEvidencePack(in)
	if err != nil {
		t.Fatalf("BuildDayEvidencePack failed: %v", err)
	}
	wire := string(prep.JSONBytes)

	if !prep.Pack.ZenRedacted {
		t.Fatal("expected ZenRedacted=true")
	}
	if strings.Contains(wire, "$") {
		t.Fatalf("zen_mode outbound JSON leaked '$' sign: %s", wire)
	}

	forbiddenSubstrings := []string{
		"net_pnl_usd", "gross_pnl_usd", "total_fees_usd",
		"avg_entry_price", "avg_exit_price", "initial_stop_price", "target_price",
		"total_qty", "max_net_position_qty", "theoretical_stop_loss_usd", "deepest_net_loss_usd",
		"1205", "1,205", "697.5", "903.75", "7045.75", "7,045.75", "7015.63", "7070", "350", "360.00", "8 手", "8手", "500美元",
	}
	for _, needle := range forbiddenSubstrings {
		if strings.Contains(wire, needle) {
			t.Errorf("zen_mode outbound JSON leaked forbidden token %q in: %s", needle, wire)
		}
	}

	// Verify R-multiples, percentages, and deterministic behavioral flags ARE preserved!
	expectedSubstrings := []string{
		`"realized_r":"1.71"`,
		`"mae_r":"0.48"`,
		`"theoretical_stop_to_single_limit_pct":"277.1"`,
		`"exceeds_single_loss_at_stop":true`,
		`"added_to_loser":true`,
		`"impulsive_reversal":true`,
		`"oversized_or_violated_winner":true`,
		`"violated_today":true`,
	}
	for _, want := range expectedSubstrings {
		if !strings.Contains(wire, want) {
			t.Errorf("expected %s in zen_mode JSON, got: %s", want, wire)
		}
	}

	// Verify <!-- entry-checklist --> round-trip preservation.
	origNotes := in.Trades[0].NotesMD
	restored := RestoreEntryChecklist("AI 起草的新交易心得", origNotes)
	if !strings.Contains(restored, "<!-- entry-checklist -->\n- [x] 已确认 Always-In") {
		t.Errorf("expected entry-checklist tail preserved, got: %q", restored)
	}
}

func TestVerifyAndWrapText_ChipsRoundingIdempotenceAndHallucination(t *testing.T) {
	t.Parallel()

	in := DayEvidenceInput{
		TradingDay:     "2026-11-26",
		ZenMode:        false,
		NetPnL:         dec("903.75"),
		RealizedR:      decPtr("6.45"),
		DeepestNetLoss: dec("-93.25"),
		RedLines: []RedLineEvidenceInput{
			{Key: "max_single_loss", Enabled: true, UnitKind: "money", Threshold: dec("350"), Actual: dec("0"), Status: "OK"},
		},
		Trades: []TradeEvidenceInput{
			{
				ID:                 "mes_001",
				Symbol:             "MES",
				Direction:          "LONG",
				TradeStyle:         "SWING",
				OpenedAt:           time.Date(2026, 11, 26, 8, 15, 0, 0, time.UTC),
				TotalQty:           decPtr("10"),
				MultiplierSnapshot: dec("5"),
				NetPnL:             dec("903.75"),
				TotalFees:          dec("17.00"),
				RealizedR:          decPtr("6.45"),
				MAER:               decPtr("0.48"),
				MFER:               decPtr("6.80"),
			},
		},
	}
	allowed := BuildAllowedNumericSet(in)

	rawProse := "本笔 MES001 净赚 +$903.75（约合 +$904，对应 +6.45R，盘中最深浮亏 -$93.25 / -0.48R，MFER 表现优异）；公式：floor($350 / (止损点数 × $5))。但幻觉金额 $123.45、符号翻转 -$903.75 与幻觉 +2.5R 及 ⟦$:+888.88⟧ 必须拦截！"

	wrapped, unverified := VerifyAndWrapText(rawProse, allowed)
	if unverified != 4 {
		t.Fatalf("expected exactly 4 unverified numbers ($123.45, -$903.75, +2.5R, +888.88), got %d in: %s", unverified, wrapped)
	}

	mustContain := []string{
		"⟦$:+903.75⟧",
		"⟦$:+904⟧",
		"⟦R:+6.45R⟧",
		"⟦$:-93.25⟧",
		"⟦R:-0.48R⟧",
		"MFER 表现优异",
		"⟦$:350⟧",
		"⟦$:5⟧",
		"⟦$:123.45⟧[未经账本核实]",
		"⟦$:-903.75⟧[未经账本核实]",
		"⟦R:+2.5R⟧[未经账本核实]",
		"⟦$:+888.88⟧[未经账本核实]",
	}
	for _, tok := range mustContain {
		if !strings.Contains(wrapped, tok) {
			t.Errorf("missing expected token %q in wrapped output: %s", tok, wrapped)
		}
	}

	// Ensure verified chips do NOT have [未经账本核实] attached.
	if strings.Contains(wrapped, "⟦$:+903.75⟧[未经账本核实]") || strings.Contains(wrapped, "⟦R:+6.45R⟧[未经账本核实]") {
		t.Errorf("verified ledger figures were falsely marked unverified: %s", wrapped)
	}

	// Idempotence check: running a second pass must produce identical text and count!
	wrappedTwice, unverifiedTwice := VerifyAndWrapText(wrapped, allowed)
	if wrappedTwice != wrapped || unverifiedTwice != unverified {
		t.Fatalf("VerifyAndWrapText is not idempotent:\npass1 (%d): %s\npass2 (%d): %s", unverified, wrapped, unverifiedTwice, wrappedTwice)
	}
}
