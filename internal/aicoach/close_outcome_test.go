package aicoach

import (
	"encoding/json"
	"testing"
	"time"

	c "portfolio/internal/contracts"
)

func TestCloseOutcomeCoachClassificationSurvivesPrivacy(t *testing.T) {
	at := time.Date(2026, 11, 25, 14, 30, 0, 0, time.UTC)
	rows := []struct {
		outcome   c.CloseOutcome
		net, want string
	}{
		{c.CloseOutcomeTakeProfit, "-1", "WIN"}, {c.CloseOutcomeTrailProfit, "200", "WIN"},
		{c.CloseOutcomeBreakeven, "-3.4", "BREAKEVEN"}, {c.CloseOutcomeTrailLoss, "0.1", "LOSS"},
		{c.CloseOutcomeStopLoss, "-100", "LOSS"}, {c.CloseOutcomeUnset, "0", "BREAKEVEN"},
	}
	for _, zen := range []bool{false, true} {
		for _, row := range rows {
			raw := TradeEvidenceInput{ID: "trade", Symbol: "MES", Direction: "LONG", TradeStyle: "SWING", OpenedAt: at, ClosedAt: &at, NetPnL: dec(row.net), CloseOutcome: row.outcome}
			// Deserialize the exact raw contract before projection; do not hand the
			// projector a separately invented approximation of the wire input.
			bytes, err := json.Marshal(raw)
			if err != nil {
				t.Fatal(err)
			}
			var tr TradeEvidenceInput
			if err = json.Unmarshal(bytes, &tr); err != nil {
				t.Fatal(err)
			}
			prep, err := BuildDayEvidencePack(DayEvidenceInput{WorkbookID: "wb", TradingDay: "2026-11-25", ZenMode: zen, Trades: []TradeEvidenceInput{tr}, NetPnL: tr.NetPnL})
			if err != nil {
				t.Fatal(err)
			}
			var pack EvidencePack
			if err = json.Unmarshal(prep.JSONBytes, &pack); err != nil {
				t.Fatal(err)
			}
			if len(pack.Trades) != 1 || pack.Trades[0].CloseOutcome != row.outcome || pack.Trades[0].OutcomeLabel != row.want {
				t.Fatalf("zen=%v row=%+v pack=%+v", zen, row, pack)
			}
			if zen && pack.Trades[0].NetPnLUSD != nil {
				t.Fatal("privacy leaked monetary value")
			}
		}
	}
}
