package paagent

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

func price(v string) c.Decimal { return dec(decimal.RequireFromString(v)) }
func bar(at int64, o, h, l, cl string) c.KlineBar {
	return c.KlineBar{OpenTime: at, Open: price(o), High: price(h), Low: price(l), Close: price(cl), Source: c.KlineSourcePublic}
}
func linearBars(n int, start int64) []c.KlineBar {
	out := make([]c.KlineBar, n)
	for i := range out {
		v := number(int64(100 + i))
		out[i] = c.KlineBar{OpenTime: start + int64(i)*300, Open: dec(v), High: dec(v.Add(number(2))), Low: dec(v.Sub(one)), Close: dec(v.Add(one)), Source: c.KlineSourcePublic}
	}
	return out
}
func TestFeatureWarmupFormingAndCoordinates(t *testing.T) {
	d := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Interval: "5m"}}
	input := linearBars(71, 100000)
	computeFeatures(&d, input, 20, input[70].OpenTime+50)
	if len(d.Bars) != 20 || d.Bars[0].Seq != 20 || d.Bars[19].Seq != 1 || d.Bars[19].OpenTime != input[69].OpenTime {
		t.Fatalf("closed coordinates: %+v", d.Bars)
	}
	if d.FormingBar == nil || d.FormingBar.Seq != 0 || d.FormingBar.Closed || d.FormingBar.OpenTime != input[70].OpenTime {
		t.Fatal("forming bar mixed into closed data")
	}
	if d.WindowFeatures.LatestEMA20.String() != "160.5" || d.WindowFeatures.LatestATR14.String() != "3" {
		t.Fatalf("wrong indicator seeds: %+v", d.WindowFeatures)
	}
	for i := 1; i < len(d.Bars); i++ {
		if d.Bars[i].OpenTime <= d.Bars[i-1].OpenTime {
			t.Fatal("not chronological")
		}
	}
	if d.WindowFeatures.PullbackBars != 0 || d.WindowFeatures.PullbackDepthATR != nil {
		t.Fatal("endpoint was treated as pivot")
	}
	// Closing at the exact interval boundary promotes the bar to K1.
	d = c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Interval: "5m"}}
	computeFeatures(&d, input, 20, input[70].OpenTime+300)
	if d.FormingBar != nil || d.Bars[19].OpenTime != input[70].OpenTime {
		t.Fatal("bar did not close at boundary")
	}
}
func TestDailyClosureAndIndicatorSeeds(t *testing.T) {
	bars := linearBars(20, 100000)
	for i := range bars {
		bars[i].OpenTime = 100000 + int64(i)*86400
	}
	d := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Interval: "1d"}}
	computeFeatures(&d, bars, 100, bars[19].OpenTime+31*3600)
	if len(d.Bars) != 20 || d.FormingBar != nil || len(d.EMA20) != 1 || d.EMA20[0].Value.String() != "110.5" {
		t.Fatalf("daily seed: %+v", d)
	}
	d = c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Interval: "1d"}}
	computeFeatures(&d, bars, 100, bars[19].OpenTime+3600)
	if len(d.Bars) != 19 || enoughBars(d) == nil {
		t.Fatal("19 closed plus forming must fail")
	}
}
func TestGeometryPatternsAndCongestion(t *testing.T) {
	bars := []c.KlineBar{bar(1000, "3", "10", "0", "8"), bar(1300, "3", "9", "1", "7"), bar(1600, "3", "8", "2", "6"), bar(1900, "1", "11", "-1", "10"), bar(2200, "3", "10", "0", "7"), bar(2500, "5", "5", "5", "5")}
	d := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Interval: "5m"}}
	computeFeatures(&d, bars, 100, 3000)
	if d.BarGeometry[1].InsideSeq != "none" || d.BarGeometry[2].InsideSeq != "ii" || d.BarGeometry[3].BarType != "outside_bull" || !d.BarGeometry[4].IOIPattern || d.BarGeometry[5].BarType != "flat" {
		t.Fatalf("patterns: %+v", d.BarGeometry)
	}
	for _, g := range d.BarGeometry {
		if g.BodyRatio.IsNegative() || g.BodyRatio.GreaterThan(one) {
			t.Fatal("ratio out of bounds")
		}
	}
	quiet := make([]c.KlineBar, 60)
	for i := range quiet {
		quiet[i] = bar(1000+int64(i)*300, "100", "101", "99", "100")
	}
	q := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Interval: "5m"}}
	computeFeatures(&q, quiet, 40, 100000)
	trend := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Interval: "5m"}}
	computeFeatures(&trend, linearBars(60, 1000), 40, 100000)
	if !q.WindowFeatures.CongestionScore.GreaterThan(trend.WindowFeatures.CongestionScore.Decimal) {
		t.Fatal("congestion must distinguish compressed overlapping windows")
	}
	if q.WindowFeatures.CongestionScore.GreaterThan(one) {
		t.Fatal("congestion exceeds one")
	}
}
func TestSwingStructureUsesLatestConfirmedPivot(t *testing.T) {
	highs := []string{"10", "15", "12", "18", "13", "19", "17", "16"}
	lows := []string{"7", "9", "6", "10", "8", "11", "12", "10"}
	var bars []c.AgentSnapshotBar
	for i := range highs {
		bars = append(bars, c.AgentSnapshotBar{KlineBar: bar(int64(i)*300, lows[i], highs[i], lows[i], highs[i]), Seq: len(highs) - i, Closed: true})
	}
	w := windowFeatures(bars, nil)
	if w.SwingStructure != "HH_HL" || w.PullbackBars != 2 || w.PullbackDepthATR.String() != "9" {
		t.Fatalf("latest pivot not used: %+v", w)
	}
	if w.LegProjectionUp == nil || w.LegProjectionUp.String() != "30" {
		t.Fatalf("leg projection: %+v", w)
	}
	for _, s := range w.Supports {
		if !s.LessThan(bars[7].Close.Decimal) {
			t.Fatal("support above close")
		}
	}
	for _, r := range w.Resistances {
		if !r.GreaterThan(bars[7].Close.Decimal) {
			t.Fatal("resistance below close")
		}
	}
}
func TestShiftReferencesAndIncrementalAnchor(t *testing.T) {
	shifted, err := shiftKlineRefs([]byte(`{"bar_from":1,"bar_to":4,"nested":["K1 -> K10",{"price":"123.45","label":"AK2 K3"}]}`), 3)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"bar_from":4`, `"bar_to":7`, `K4 -\u003e K13`, `AK2 K6`, `123.45`} {
		if !strings.Contains(string(shifted), want) {
			t.Fatalf("missing %s in %s", want, shifted)
		}
	}
	base := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Symbol: "MES", Interval: "5m", State: c.AgentRunStateDone}, Bars: c.List[c.AgentSnapshotBar]{{KlineBar: bar(1000, "1", "2", "1", "2"), Seq: 1, Closed: true}}}
	current := base
	current.Bars = append(append(c.List[c.AgentSnapshotBar]{}, base.Bars...), c.AgentSnapshotBar{KlineBar: bar(1300, "1", "2", "1", "2"), Seq: 1, Closed: true})
	if n, a := incrementalBase(current, &base, false); n != 1 || a != 1000 {
		t.Fatalf("anchor %d/%d", n, a)
	}
	current.Bars = current.Bars[1:]
	if n, _ := incrementalBase(current, &base, false); n != 0 {
		t.Fatal("missing anchor accepted")
	}
}
func TestMoneyStreamEverySplit(t *testing.T) {
	for _, text := range []string{"value $123.45 end", "value 123.45 USD end", "value USD\n123.45 end", "value 123.45美元 end", "value ⟦$:123.45⟧ end"} {
		for split := 0; split <= len(text); split++ {
			if split < len(text) && text[split]&0xc0 == 0x80 {
				continue
			}
			var s moneyStream
			got := s.push(text[:split], false) + s.push(text[split:], true)
			if strings.Contains(got, "123.45") {
				t.Fatalf("split %d leaked %q", split, got)
			}
		}
	}
	var s moneyStream
	if got := s.push(`{"entry_price":"123.45","ref":"K1"}`, true); !json.Valid([]byte(got)) || !strings.Contains(got, "123.45") {
		t.Fatalf("chart price damaged: %s", got)
	}
}
