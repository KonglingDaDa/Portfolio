package macrocal

import (
	"slices"
	"strings"
	"testing"
	"time"
)

func TestEventsForDay_OfficialSchedulesAndCollisions(t *testing.T) {
	t.Parallel()

	// 2024-06-12: famous double-macro day with 08:30 ET CPI followed by 14:00 ET FOMC + SEP.
	june12 := EventsForDay("2024-06-12")
	if len(june12) != 2 {
		t.Fatalf("expected 2 events on 2024-06-12, got %d: %+v", len(june12), june12)
	}
	if june12[0].Category != CategoryCPI || june12[0].TimeET != "08:30 ET" || june12[0].Impact != ImpactCritical {
		t.Errorf("unexpected first event on 2024-06-12: %+v", june12[0])
	}
	if !strings.Contains(june12[0].VolatilityHintCN, "ADR") {
		t.Errorf("expected ADR volatility guidance on CPI event, got %q", june12[0].VolatilityHintCN)
	}
	if june12[1].Category != CategoryFOMC || june12[1].TimeET != "14:00 ET" || !strings.Contains(june12[1].TitleCN, "SEP") {
		t.Errorf("unexpected second event on 2024-06-12: %+v", june12[1])
	}

	// 2024-11-07: Thursday FOMC (shifted after U.S. Presidential Election).
	nov7 := EventsForDay("2024-11-07")
	if len(nov7) != 1 || nov7[0].Category != CategoryFOMC {
		t.Fatalf("expected Thursday FOMC on 2024-11-07, got %+v", nov7)
	}

	// 2026-07-02: Thursday NFP (shifted ahead of July 3 Independence Day observed).
	jul2 := EventsForDay("2026-07-02")
	if len(jul2) != 1 || jul2[0].Category != CategoryNFP || jul2[0].TimeET != "08:30 ET" {
		t.Fatalf("expected Thursday NFP on 2026-07-02, got %+v", jul2)
	}

	// 2026-11-25: Core PCE before Thanksgiving.
	nov25 := EventsForDay("2026-11-25")
	if len(nov25) != 1 || nov25[0].Category != CategoryPCE || nov25[0].TimeET != "08:30 ET" {
		t.Fatalf("expected Core PCE on 2026-11-25, got %+v", nov25)
	}
}

func TestQuarterlyWitchingAndRollWeek_HolidayShifts(t *testing.T) {
	t.Parallel()

	// June 2026: Friday June 19 is Juneteenth (NYSE closed), so Quadruple Witching settles Thursday June 18,
	// while CME Roll Date is Monday June 15 (M26 -> U26).
	rollMon := EventsForDay("2026-06-15")
	if len(rollMon) != 1 || rollMon[0].Category != CategoryRollWeek || !strings.Contains(rollMon[0].TitleCN, "M26 → U26") {
		t.Fatalf("expected CME Roll Date M26 -> U26 on 2026-06-15, got %+v", rollMon)
	}

	// Wednesday June 17, 2026 has BOTH FOMC (with SEP) AND CME Roll Week!
	jun17 := EventsForDay("2026-06-17")
	cats := make([]Category, 0, len(jun17))
	for _, ev := range jun17 {
		cats = append(cats, ev.Category)
	}
	if !slices.Contains(cats, CategoryFOMC) || !slices.Contains(cats, CategoryRollWeek) {
		t.Fatalf("expected both FOMC and ROLL_WEEK on 2026-06-17, got %+v", jun17)
	}

	witchThu26 := EventsForDay("2026-06-18")
	if len(witchThu26) != 1 || witchThu26[0].Category != CategoryQuadWitching {
		t.Fatalf("expected holiday-shifted Quadruple Witching on 2026-06-18, got %+v", witchThu26)
	}
	if got := EventsForDay("2026-06-19"); len(got) != 0 {
		t.Fatalf("expected no Witching/Roll event on Juneteenth holiday 2026-06-19, got %+v", got)
	}

	// June 2027: June 19 is Saturday -> Juneteenth observed Friday June 18 -> Witching moves to Thursday June 17.
	witchThu27 := EventsForDay("2027-06-17")
	if len(witchThu27) != 1 || witchThu27[0].Category != CategoryQuadWitching {
		t.Fatalf("expected holiday-shifted Quadruple Witching on 2027-06-17, got %+v", witchThu27)
	}

	// December 2026: Roll Date Monday Dec 14 (Z26 -> H27), Witching Friday Dec 18.
	decRoll := EventsForDay("2026-12-14")
	if len(decRoll) != 1 || decRoll[0].Category != CategoryRollWeek || !strings.Contains(decRoll[0].TitleCN, "Z26 → H27") {
		t.Fatalf("expected Z26 -> H27 Roll Date on 2026-12-14, got %+v", decRoll)
	}
	decWitch := EventsForDay("2026-12-18")
	if len(decWitch) != 1 || decWitch[0].Category != CategoryQuadWitching {
		t.Fatalf("expected Quadruple Witching on 2026-12-18, got %+v", decWitch)
	}
}

func TestEventsInRange_Coverage2024To2027AndFallback(t *testing.T) {
	t.Parallel()

	all := EventsInRange("2024-01-01", "2027-12-31")
	counts := map[Category]int{}
	for _, ev := range all {
		counts[ev.Category]++
		if ev.ID == "" || ev.TitleCN == "" || ev.VolatilityHintCN == "" || ev.TimeET == "" {
			t.Fatalf("incomplete event metadata: %+v", ev)
		}
	}

	if counts[CategoryFOMC] != 32 {
		t.Errorf("expected 32 scheduled FOMC events across 2024–2027 (8 per year), got %d", counts[CategoryFOMC])
	}
	if counts[CategoryQuadWitching] != 16 {
		t.Errorf("expected 16 Quadruple Witching events across 2024–2027 (4 per year), got %d", counts[CategoryQuadWitching])
	}
	if counts[CategoryCPI] < 46 || counts[CategoryPCE] < 46 || counts[CategoryNFP] < 46 {
		t.Errorf("unexpected monthly inflation/jobs event counts across 2024–2027: %+v", counts)
	}
	if counts[CategoryRollWeek] < 50 {
		t.Errorf("expected quarterly roll week coverage across 2024–2027, got %d", counts[CategoryRollWeek])
	}

	// Out-of-window 2028 algorithmic rules: March 2028 Roll Date 2028-03-13, Witching 2028-03-17.
	if evs := EventsForDay("2028-03-13"); len(evs) != 1 || evs[0].Category != CategoryRollWeek {
		t.Errorf("expected algorithmic 2028 Roll Date on 2028-03-13, got %+v", evs)
	}
	if evs := EventsForDay("2028-03-17"); len(evs) != 1 || evs[0].Category != CategoryQuadWitching {
		t.Errorf("expected algorithmic 2028 Witching on 2028-03-17, got %+v", evs)
	}
	if evs := EventsForDay("2028-01-07"); len(evs) != 1 || evs[0].Category != CategoryNFP {
		t.Errorf("expected algorithmic 2028 NFP on 2028-01-07, got %+v", evs)
	}

	// Invalid inputs & inverted ranges return nil safely.
	if got := EventsForDay("bad-date"); got != nil {
		t.Errorf("expected nil for invalid date, got %+v", got)
	}
	if got := EventsInRange("2026-05-10", "2026-05-01"); got != nil {
		t.Errorf("expected nil for inverted range, got %+v", got)
	}
	if !IsHighImpactDay("2026-03-18") {
		t.Error("expected 2026-03-18 FOMC day to be high impact")
	}
	if IsHighImpactDay("2026-03-16") {
		t.Error("expected MEDIUM Roll Date alone not to be marked CRITICAL/HIGH")
	}
}

func TestSessionCutoffsDST(t *testing.T) {
	t.Parallel()

	// Summer EDT (UTC-4): 16:00 EDT = 20:00 UTC; 17:00 EDT = 21:00 UTC.
	rthSummer, err := RTHCloseUTC("2026-06-18")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if want := time.Date(2026, 6, 18, 20, 0, 0, 0, time.UTC); !rthSummer.Equal(want) {
		t.Errorf("got summer RTH close %v, want %v", rthSummer, want)
	}

	// Winter EST (UTC-5): 17:00 EST = 22:00 UTC.
	globexWinter, err := TradingDayCutoffUTC("2026-12-09")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if want := time.Date(2026, 12, 9, 22, 0, 0, 0, time.UTC); !globexWinter.Equal(want) {
		t.Errorf("got winter cutoff %v, want %v", globexWinter, want)
	}

	if _, err := TradingDayCutoffUTC("2026/12/09"); err == nil {
		t.Error("expected error for non-ISO date format")
	}
}
