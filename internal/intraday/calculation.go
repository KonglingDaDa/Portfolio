package intraday

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	_ "time/tzdata" // Desktop builds must work without the host's IANA database.

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

const (
	dateLayout      = "2006-01-02"
	timestampLayout = "2006-01-02T15:04:05.000000000Z"
	// Averages, R and prorated fees can have nonterminating decimals. Round
	// only at the division boundary; never calculate closed P&L from rounded averages.
	divisionPlaces = 24
)

var futuresSuffix = regexp.MustCompile(`^(.+)[FGHJKMNQUVXZ][0-9]{1,2}$`)
var eastern = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		panic(err)
	}
	return loc
}()

type invalidRequest string

func (e invalidRequest) Error() string { return string(e) }

type instrument struct {
	symbol, assetClass string
	multiplier, fee    decimal.Decimal
}

func resolveInstrument(ctx context.Context, q querier, symbol, keepSymbol string) (instrument, error) {
	const fields = `SELECT symbol, asset_class, multiplier, default_fee_per_unit FROM instruments WHERE `
	symbol = strings.ToUpper(strings.TrimSpace(symbol))
	if symbol == "" {
		return instrument{}, invalidRequest("Symbol is required")
	}
	var i instrument
	scan := func(query string, args ...any) error {
		return q.QueryRowContext(ctx, fields+query, args...).Scan(&i.symbol, &i.assetClass, &i.multiplier, &i.fee)
	}
	// Prefer an exact symbol (including a deliberately registered delivery code).
	err := scan(`symbol = ? AND (is_active = 1 OR symbol = ?)`, symbol, keepSymbol)
	if errors.Is(err, sql.ErrNoRows) {
		root := symbol
		if match := futuresSuffix.FindStringSubmatch(symbol); match != nil {
			root = match[1]
		}
		// Delivery suffixes may only resolve to futures; prefer a canonical root
		// over aliases and reject ambiguity instead of choosing an arbitrary multiplier.
		if root != symbol {
			err = scan(`symbol = ? AND asset_class = 'FUTURES' AND (is_active = 1 OR symbol = ?)`, root, keepSymbol)
		}
		if errors.Is(err, sql.ErrNoRows) {
			err = scan(`root_symbol = ? AND (? = ? OR asset_class = 'FUTURES') AND (is_active = 1 OR symbol = ?)
				AND (symbol = ? OR (SELECT COUNT(*) FROM instruments WHERE root_symbol = ?
				AND (? = ? OR asset_class = 'FUTURES') AND (is_active = 1 OR symbol = ?)) = 1)`,
				root, root, symbol, keepSymbol, keepSymbol, root, root, symbol, keepSymbol)
		}
	}
	if errors.Is(err, sql.ErrNoRows) {
		return instrument{}, invalidRequest("Unknown, inactive or ambiguous instrument: " + symbol)
	}
	if err != nil {
		return instrument{}, err
	}
	if !i.multiplier.IsPositive() || i.fee.IsNegative() {
		return instrument{}, fmt.Errorf("invalid multiplier or fee configured for %s", i.symbol)
	}
	return i, nil
}

func validRecordedAt(t time.Time) bool {
	year := t.UTC().Year()
	return !t.IsZero() && year > 0 && year < 9999
}

func tradingDate(opened time.Time, assetClass string) (string, int) {
	local := opened.In(eastern)
	if assetClass == "FUTURES" && local.Hour() >= 18 {
		local = local.AddDate(0, 0, 1)
	}
	return local.Format(dateLayout), int(local.Weekday())
}

func decimalPtr(d decimal.Decimal) *c.Decimal { return &c.Decimal{Decimal: d} }
func value[T any](p *T) (v T) {
	if p != nil {
		return *p
	}
	return v
}
func upper(s string) string { return strings.ToUpper(strings.TrimSpace(s)) }

func normalizeTrade(in c.TradeInput, i instrument, raw string) (c.TradeDetail, error) {
	if in.TradeStyle == "" {
		in.TradeStyle = c.TradeStyleSwing
	}
	if in.TradeStyle != c.TradeStyleSwing && in.TradeStyle != c.TradeStyleScalp {
		return c.TradeDetail{}, invalidRequest("Invalid trade_style")
	}
	grade := value(in.Grade)
	if grade == "" {
		grade = c.GradeNone
	}
	if !slices.Contains([]c.Grade{c.GradeA, c.GradeB, c.GradeC, c.GradeF, c.GradeNone}, grade) {
		return c.TradeDetail{}, invalidRequest("Invalid grade")
	}
	adherence := value(in.PlanAdherence)
	if adherence == "" {
		adherence = c.PlanAdherenceUnrated
	}
	if !slices.Contains([]c.PlanAdherence{c.PlanAdherenceOnPlan, c.PlanAdherencePartial, c.PlanAdherenceOffPlan, c.PlanAdherenceUnrated}, adherence) {
		return c.TradeDetail{}, invalidRequest("Invalid plan_adherence")
	}
	if in.TotalQty != nil && !in.TotalQty.IsPositive() {
		return c.TradeDetail{}, invalidRequest("Total quantity must be positive")
	}
	if in.TotalFees != nil && in.TotalFees.IsNegative() {
		return c.TradeDetail{}, invalidRequest("Total fees must be nonnegative")
	}
	// Prices can be zero or negative on some futures markets.
	return c.TradeDetail{Trade: c.Trade{
		WorkbookID: in.WorkbookID, Symbol: i.symbol, RawSymbol: raw, TradeStyle: in.TradeStyle,
		MultiplierSnapshot: c.Decimal{Decimal: i.multiplier}, InitialStopPrice: in.InitialStopPrice, TargetPrice: in.TargetPrice,
		MAEPrice: in.MAEPrice, MFEPrice: in.MFEPrice, MarketCycle: value(in.MarketCycle), AlwaysIn: value(in.AlwaysIn),
		SetupTags: in.SetupTags, MistakeTags: in.MistakeTags, PlanAdherence: adherence, Grade: grade, NotesMD: value(in.NotesMD),
		ScreenshotAttachmentID: in.ScreenshotAttachmentID,
	}}, nil
}

func manualRInput(in c.TradeInput) (*c.Decimal, error) {
	if in.IsManualR != nil {
		if !*in.IsManualR {
			return nil, nil
		}
		if in.RealizedR == nil {
			return nil, invalidRequest("is_manual_r requires realized_r")
		}
	}
	return in.RealizedR, nil
}

func quickTrade(in c.TradeInput, base c.TradeDetail, i instrument, manualR *c.Decimal) (c.TradeDetail, error) {
	if len(in.ExecutionLegs) != 0 || in.OpenedAt == nil || !validRecordedAt(*in.OpenedAt) {
		return base, invalidRequest("QUICK requires opened_at and does not accept execution legs")
	}
	if in.ClosedAt != nil && (!validRecordedAt(*in.ClosedAt) || in.ClosedAt.Before(*in.OpenedAt)) {
		return base, invalidRequest("Closed time must be valid and not precede opened time")
	}
	dir := value(in.Direction)
	if dir != c.DirectionLong && dir != c.DirectionShort {
		return base, invalidRequest("QUICK requires direction LONG or SHORT")
	}
	base.Direction = dir
	base.OpenedAt = in.OpenedAt.UTC()
	// QUICK is a retrospective record of realized P&L. If no close time is
	// known, use the sole recorded instant so it participates in closed-trade analytics.
	closed := base.OpenedAt
	if in.ClosedAt != nil {
		closed = in.ClosedAt.UTC()
	}
	base.ClosedAt = &closed
	base.TotalFees = value(in.TotalFees)
	base.TotalQty, base.AvgEntryPrice, base.AvgExitPrice = in.TotalQty, in.AvgEntryPrice, in.AvgExitPrice
	if in.AvgEntryPrice != nil && in.AvgExitPrice != nil && in.TotalQty != nil {
		gross := signed(in.AvgExitPrice.Sub(in.AvgEntryPrice.Decimal), dir).Mul(in.TotalQty.Decimal).Mul(i.multiplier)
		base.GrossPnL = decimalPtr(gross)
		if in.TotalFees == nil {
			base.TotalFees.Decimal = i.fee.Mul(in.TotalQty.Decimal).Mul(decimal.NewFromInt(2))
		}
		base.NetPnL.Decimal = gross.Sub(base.TotalFees.Decimal)
	}
	if in.NetPnL != nil {
		base.NetPnL = *in.NetPnL
	} else if base.GrossPnL == nil {
		return base, invalidRequest("QUICK requires net_pnl or quantity and both prices")
	}
	finishTrade(&base, i, manualR, in.AvgEntryPrice, in.TotalQty)
	return base, nil
}

func signed(d decimal.Decimal, direction c.Direction) decimal.Decimal {
	if direction == c.DirectionShort {
		return d.Neg()
	}
	return d
}

func finishTrade(t *c.TradeDetail, i instrument, manualR, firstEntryPrice, firstOpenQty *c.Decimal) {
	t.TradingDay, t.Weekday = tradingDate(t.OpenedAt, i.assetClass)
	t.IsManualR = manualR != nil
	t.RealizedR = manualR
	if firstEntryPrice == nil || firstOpenQty == nil || t.InitialStopPrice == nil {
		return
	}
	// Excursions and initial risk are measured from the original entry, not the
	// aggregate price or size after later scale-ins and partial closes.
	movement := func(price *c.Decimal) decimal.Decimal {
		return signed(price.Sub(firstEntryPrice.Decimal), t.Direction).Mul(firstOpenQty.Decimal).Mul(i.multiplier)
	}
	risk := movement(t.InitialStopPrice).Abs()
	if !risk.IsPositive() {
		return
	}
	if !t.IsManualR {
		t.InitialRisk1R = decimalPtr(risk)
		if t.ClosedAt != nil {
			t.RealizedR = decimalPtr(t.NetPnL.DivRound(risk, divisionPlaces))
		}
	}
	if t.TargetPrice != nil {
		t.PlannedR = decimalPtr(movement(t.TargetPrice).Abs().DivRound(risk, divisionPlaces))
	}
	if t.MAEPrice != nil {
		// Excursions are magnitudes: moving only in the opposite direction is zero.
		t.MAER = decimalPtr(decimal.Max(decimal.Zero, movement(t.MAEPrice).Neg()).DivRound(risk, divisionPlaces))
	}
	if t.MFEPrice != nil {
		t.MFER = decimalPtr(decimal.Max(decimal.Zero, movement(t.MFEPrice)).DivRound(risk, divisionPlaces))
	}
}

type position struct {
	trade                                        c.TradeDetail
	openQty, closedQty, boughtValue, closedValue decimal.Decimal
}

// executionTrades consumes one delivery contract's fills in timestamp order.
// A single fill that crosses zero becomes two legs with a conserved total fee.
func executionTrades(legs []c.ExecutionLeg, base c.TradeDetail, i instrument, manualR *c.Decimal) ([]c.TradeDetail, error) {
	if len(legs) == 0 {
		return nil, invalidRequest("EXECUTIONS requires at least one execution leg")
	}
	legs = slices.Clone(legs)
	slices.SortStableFunc(legs, func(a, b c.ExecutionLeg) int { return a.ExecutedAt.Compare(b.ExecutedAt) })
	var out []c.TradeDetail
	var pos *position
	complete := func() {
		t := &pos.trade
		t.TotalQty = decimalPtr(pos.openQty)
		t.AvgEntryPrice = decimalPtr(pos.boughtValue.DivRound(pos.openQty, divisionPlaces))
		if pos.closedQty.IsPositive() {
			t.AvgExitPrice = decimalPtr(pos.closedValue.DivRound(pos.closedQty, divisionPlaces))
			cost := pos.boughtValue
			if !pos.closedQty.Equal(pos.openQty) {
				cost = cost.Mul(pos.closedQty).DivRound(pos.openQty, divisionPlaces)
			}
			t.GrossPnL = decimalPtr(signed(pos.closedValue.Sub(cost), t.Direction).Mul(i.multiplier))
			t.NetPnL.Decimal = t.GrossPnL.Decimal
		}
		t.NetPnL.Decimal = t.NetPnL.Sub(t.TotalFees.Decimal)
		// The first stored leg is the initial exposure, including only the
		// remaining quantity if it started as the opening side of a flip.
		first := &t.Executions[0]
		finishTrade(t, i, nil, &first.Price, &first.Qty)
		out = append(out, *t)
	}
	for _, leg := range legs {
		if !validRecordedAt(leg.ExecutedAt) || !leg.Qty.IsPositive() || (leg.Action != c.ExecutionActionBuy && leg.Action != c.ExecutionActionSell) || (leg.Fee != nil && leg.Fee.IsNegative()) {
			return nil, invalidRequest("Each execution requires time, BUY/SELL, positive quantity and a nonnegative fee")
		}
		at := leg.ExecutedAt.UTC()
		qty, fee := leg.Qty.Decimal, i.fee.Mul(leg.Qty.Decimal)
		if leg.Fee != nil {
			fee = leg.Fee.Decimal
		}
		dir := c.DirectionLong
		if leg.Action == c.ExecutionActionSell {
			dir = c.DirectionShort
		}
		for qty.IsPositive() {
			if pos == nil {
				pos = &position{trade: base}
				pos.trade.OpenedAt, pos.trade.Direction = at, dir
			}
			t := &pos.trade
			part, partFee := qty, fee
			closing := dir != t.Direction
			if closing {
				remaining := pos.openQty.Sub(pos.closedQty)
				if part.GreaterThan(remaining) {
					part = remaining
					// A default per-unit fee is exact, even when the quantity ratio repeats.
					if leg.Fee == nil {
						partFee = i.fee.Mul(part)
					} else {
						// Keep the original fee's full scale before allocating the
						// remainder; rounding cannot allocate more than the fee.
						places := divisionPlaces + max(0, -fee.Exponent())
						partFee = fee.Mul(part).DivRound(qty, places)
					}
				}
				pos.closedQty = pos.closedQty.Add(part)
				pos.closedValue = pos.closedValue.Add(part.Mul(leg.Price.Decimal))
			} else {
				pos.openQty = pos.openQty.Add(part)
				pos.boughtValue = pos.boughtValue.Add(part.Mul(leg.Price.Decimal))
			}
			t.Executions = append(t.Executions, c.TradeExecution{ExecutedAt: at, Action: leg.Action, Qty: c.Decimal{Decimal: part}, Price: leg.Price, Fee: c.Decimal{Decimal: partFee}, LegNote: value(leg.LegNote), SortOrder: len(t.Executions)})
			t.TotalFees.Decimal = t.TotalFees.Add(partFee)
			qty, fee = qty.Sub(part), fee.Sub(partFee)
			if closing && pos.closedQty.Equal(pos.openQty) {
				t.ClosedAt = &at
				complete()
				pos = nil
			}
		}
	}
	if pos != nil {
		complete()
	}
	if manualR != nil {
		if len(out) != 1 || out[0].ClosedAt == nil {
			return nil, invalidRequest("Manual realized_r applies only to one closed position")
		}
		t := &out[0]
		t.RealizedR, t.IsManualR, t.InitialRisk1R = manualR, true, nil
	}
	return out, nil
}
