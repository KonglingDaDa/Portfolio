package stocks

import (
	"fmt"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

type inventoryError struct {
	ID, Symbol, Account string
	Wanted, Available   decimal.Decimal
}

func (e inventoryError) Error() string {
	return fmt.Sprintf("%s SELL requires %s shares, but only %s are available in account %s", e.Symbol, e.Wanted, e.Available, e.Account)
}

type lot struct {
	id                                        string
	opened                                    time.Time
	original, remaining, originalBasis, basis decimal.Decimal
}
type positionKey struct{ account, symbol string }
type split struct {
	day    string
	serial int
	ratio  decimal.Decimal
}
type fill struct {
	serial int
	price  decimal.Decimal
}
type position struct {
	lots                                                    []*lot
	head                                                    int
	qty, basis, realized, soldBasis, dividends, taxWithheld decimal.Decimal
	splits                                                  []split
	traded                                                  bool
	firstOpened, lastActivity, lastSale                     time.Time
}
type ledger struct {
	positions, open                                                            map[positionKey]*position
	fills                                                                      map[string]fill
	serial                                                                     int
	cash, external, realized, dividends, tradeFees, otherFees, taxes, interest decimal.Decimal
}

func newLedger() *ledger {
	return &ledger{positions: map[positionKey]*position{}, open: map[positionKey]*position{}, fills: map[string]fill{}}
}
func (l *ledger) get(k positionKey) *position {
	p := l.positions[k]
	if p == nil {
		p = &position{}
		l.positions[k] = p
	}
	return p
}
func external(a c.StockActivity) bool {
	return a.ActivityType == c.StockActivityTypeDeposit || a.ActivityType == c.StockActivityTypeWithdrawal
}

// Every cash change comes from NetAmount. BUY and cash-funded DRIP basis use
// actual cash paid, while SELL realizes net cash received less consumed basis.
// A combined zero-cash DRIP implicitly receives and reinvests its dividend;
// the two legs cancel in cash and create one independently tracked lot.
func (l *ledger) apply(a c.StockActivity) error { return l.applyWithLots(a, nil) }

func (l *ledger) applyWithLots(a c.StockActivity, lots *c.List[c.StockLotUse]) error {
	l.serial++
	net := a.NetAmount.Decimal
	if external(a) {
		l.cash = l.cash.Add(net)
		l.external = l.external.Add(net)
		return nil
	}
	l.cash = l.cash.Add(net)
	var p *position
	key := positionKey{account: a.AccountID}
	if a.Symbol != nil {
		key.symbol = *a.Symbol
		p = l.get(key)
		p.lastActivity = a.OccurredAt
	}
	switch a.ActivityType {
	case c.StockActivityTypeBuy, c.StockActivityTypeDrip:
		if p == nil || a.Qty == nil || a.Price == nil {
			return fmt.Errorf("missing buy fields in %s", a.ID)
		}
		l.tradeFees = l.tradeFees.Add(a.Fee.Decimal)
		if !p.traded {
			p.firstOpened = a.OccurredAt
		}
		basis := net.Neg()
		if a.ActivityType == c.StockActivityTypeDrip && net.IsZero() {
			basis = a.Qty.Mul(a.Price.Decimal).Add(a.Fee.Decimal)
			l.dividends = l.dividends.Add(basis)
			p.dividends = p.dividends.Add(basis)
		}
		qty := a.Qty.Decimal
		p.lots = append(p.lots, &lot{id: a.ID, opened: a.OccurredAt, original: qty, remaining: qty, originalBasis: basis, basis: basis})
		p.traded = true
		p.qty = p.qty.Add(qty)
		p.basis = p.basis.Add(basis)
		l.open[key] = p
		l.fills[key.symbol] = fill{l.serial, a.Price.Decimal}
	case c.StockActivityTypeSell:
		if p == nil || a.Qty == nil || a.Price == nil {
			return fmt.Errorf("missing sell fields in %s", a.ID)
		}
		qty := a.Qty.Decimal
		if qty.GreaterThan(p.qty) {
			return inventoryError{a.ID, key.symbol, a.AccountID, qty, p.qty}
		}
		l.tradeFees = l.tradeFees.Add(a.Fee.Decimal)
		p.lastSale = a.OccurredAt
		consumed := p.consume(qty, lots)
		pnl := net.Sub(consumed)
		p.realized = p.realized.Add(pnl)
		p.soldBasis = p.soldBasis.Add(consumed)
		l.realized = l.realized.Add(pnl)
		if p.qty.IsZero() {
			delete(l.open, key)
		}
		l.fills[key.symbol] = fill{l.serial, a.Price.Decimal}
	case c.StockActivityTypeSplit:
		if p == nil || a.SplitRatio == nil || !a.SplitRatio.IsPositive() {
			return fmt.Errorf("missing split fields in %s", a.ID)
		}
		p.adjustSplit(split{dayOf(a.OccurredAt), l.serial, a.SplitRatio.Decimal})
	case c.StockActivityTypeDividend:
		if p == nil {
			return fmt.Errorf("missing dividend symbol in %s", a.ID)
		}
		p.dividends = p.dividends.Add(net)
		l.dividends = l.dividends.Add(net)
	case c.StockActivityTypeFee:
		l.otherFees = l.otherFees.Sub(net)
	case c.StockActivityTypeTax:
		l.taxes = l.taxes.Sub(net)
		if p != nil {
			p.taxWithheld = p.taxWithheld.Sub(net)
		}
	case c.StockActivityTypeInterest:
		l.interest = l.interest.Add(net)
	default:
		return fmt.Errorf("unknown activity type %q", a.ActivityType)
	}
	return nil
}
func (p *position) adjustSplit(s split) {
	p.splits = append(p.splits, s)
	p.qty = p.qty.Mul(s.ratio)
	for _, lot := range p.lots[p.head:] {
		lot.remaining = lot.remaining.Mul(s.ratio)
		lot.original = lot.original.Mul(s.ratio)
	}
}
func (p *position) consume(qty decimal.Decimal, uses *c.List[c.StockLotUse]) decimal.Decimal {
	record := func(l *lot, qty, cost decimal.Decimal) {
		if uses != nil {
			*uses = append(*uses, c.StockLotUse{LotID: l.id, OpenedAt: l.opened, Qty: dec(qty), CostBasis: dec(cost)})
		}
	}
	remaining, used := qty, zero()
	for remaining.IsPositive() {
		lot := p.lots[p.head]
		if remaining.GreaterThanOrEqual(lot.remaining) {
			record(lot, lot.remaining, lot.basis)
			remaining = remaining.Sub(lot.remaining)
			used = used.Add(lot.basis)
			lot.remaining, lot.basis = zero(), zero()
			p.head++
			continue
		}
		// Round only the allocation, never the remaining total. Final depletion
		// takes all residual basis rather than multiplying a rounded unit price.
		cost := div(lot.basis.Mul(remaining), lot.remaining)
		cost = decimal.Min(cost, lot.basis)
		record(lot, remaining, cost)
		lot.remaining = lot.remaining.Sub(remaining)
		lot.basis = lot.basis.Sub(cost)
		used = used.Add(cost)
		remaining = zero()
	}
	p.qty = p.qty.Sub(qty)
	p.basis = p.basis.Sub(used)
	return used
}

func (p *position) price(cached *c.StockQuote, last fill) *c.Decimal {
	price := last.price
	if cached != nil {
		price = cached.ClosePrice.Decimal
	}
	if !price.IsPositive() {
		return nil
	}
	ratio := one
	for i := len(p.splits) - 1; i >= 0; i-- {
		s := p.splits[i]
		// Cached closes on split day are already post-split. Fill order
		// disambiguates activities sharing a timestamp, e.g. CSV date-only rows.
		if (cached != nil && s.day <= cached.QuoteDate) || (cached == nil && s.serial <= last.serial) {
			break
		}
		ratio = ratio.Mul(s.ratio)
	}
	if !ratio.Equal(one) {
		price = div(price, ratio)
	}
	return ptr(price)
}
func (p *position) holding(k positionKey, asset asset, quote *c.StockQuote, last fill, plan *c.StockPositionPlan) c.HoldingPosition {
	out := c.HoldingPosition{AccountID: k.account, Symbol: k.symbol, Name: asset.name, Status: c.HoldingStatusClosed, Qty: dec(p.qty), CostBasis: dec(p.basis), RealizedPnL: dec(p.realized), RealizedPct: pct(p.realized, p.soldBasis), NetDividends: dec(p.dividends), TaxWithheld: dec(p.taxWithheld), Plan: plan}
	out.FirstOpenedAt = &p.firstOpened
	if p.qty.IsZero() {
		out.LastActivityAt = &p.lastSale
		for _, lot := range p.lots {
			out.Lots = append(out.Lots, lot.dto())
		}
		return out
	}
	out.Status = c.HoldingStatusOpen
	out.LastActivityAt = &p.lastActivity
	out.AvgCost = ptr(div(p.basis, p.qty))
	price := p.price(quote, last)
	out.Quote, out.LatestPrice = quote, price
	if price != nil {
		market := p.qty.Mul(price.Decimal)
		unrealized := market.Sub(p.basis)
		out.MarketValue, out.UnrealizedPnL, out.UnrealizedPct = ptr(market), ptr(unrealized), pct(unrealized, p.basis)
		if plan != nil {
			if plan.StopPrice != nil {
				out.StopDistancePct = pct(price.Sub(plan.StopPrice.Decimal), price.Decimal)
			}
			if plan.TargetPrice != nil {
				out.TargetDistancePct = pct(plan.TargetPrice.Sub(price.Decimal), price.Decimal)
			}
		}
	}
	for _, lot := range p.lots[p.head:] {
		out.Lots = append(out.Lots, lot.dto())
	}
	return out
}

func (l lot) dto() c.HoldingLot {
	unit := div(l.originalBasis, l.original)
	if l.remaining.IsPositive() {
		unit = div(l.basis, l.remaining)
	}
	return c.HoldingLot{ID: l.id, OpenActivityID: l.id, OpenedAt: l.opened, OriginalQty: dec(l.original), RemainingQty: dec(l.remaining), CostBasis: dec(l.basis), UnitCost: dec(unit)}
}
