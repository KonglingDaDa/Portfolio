package ai

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

type positionEvidence struct {
	account, symbol string
	qty             decimal.Decimal
	lastSplit       string
}

func (s service) stockEvidence(ctx context.Context, f c.StockFilter) (map[string]any, bool, error) {
	day := time.Now().UTC().Format(time.DateOnly)
	if f.DateTo != nil {
		day = *f.DateTo
	}
	if _, err := time.Parse(time.DateOnly, day); err != nil {
		return nil, false, &configInputError{"截止日无效"}
	}
	if f.DateFrom != nil {
		if _, err := time.Parse(time.DateOnly, *f.DateFrom); err != nil || *f.DateFrom > day {
			return nil, false, &configInputError{"起始日无效"}
		}
	}
	account := ""
	if f.AccountID != nil {
		account = *f.AccountID
	}
	rows, err := s.database.QueryContext(ctx, `SELECT a.account_id,COALESCE(a.symbol,''),a.activity_type,a.net_amount,a.qty,a.split_ratio,a.occurred_at FROM stock_activities a JOIN stock_accounts b ON b.id=a.account_id WHERE (?='' AND b.is_archived=0 OR b.id=?) AND substr(a.occurred_at,1,10)<=? ORDER BY a.occurred_at,a.id`, account, account, day)
	if err != nil {
		return nil, false, err
	}
	cash := decimal.Zero
	positions := map[string]*positionEvidence{}
	for rows.Next() {
		var account, symbol, kind, net, at string
		var qty, split sql.NullString
		if err = rows.Scan(&account, &symbol, &kind, &net, &qty, &split, &at); err != nil {
			rows.Close()
			return nil, false, err
		}
		n, e := decimal.NewFromString(net)
		if e != nil {
			rows.Close()
			return nil, false, e
		}
		cash = cash.Add(n)
		if symbol == "" {
			continue
		}
		key := account + "\x00" + symbol
		p := positions[key]
		if p == nil {
			p = &positionEvidence{account: account, symbol: symbol}
			positions[key] = p
		}
		if kind == "BUY" || kind == "DRIP" || kind == "SELL" {
			q, e := decimal.NewFromString(qty.String)
			if e != nil {
				rows.Close()
				return nil, false, e
			}
			if kind == "SELL" {
				p.qty = p.qty.Sub(q)
			} else {
				p.qty = p.qty.Add(q)
			}
		}
		if kind == "SPLIT" {
			ratio, e := decimal.NewFromString(split.String)
			if e != nil || !ratio.IsPositive() {
				rows.Close()
				return nil, false, errors.New("invalid split ratio")
			}
			p.qty = p.qty.Mul(ratio)
			p.lastSplit = at[:10]
		}
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return nil, false, err
	}
	var prefs string
	err = s.database.QueryRowContext(ctx, "SELECT value_json FROM app_settings WHERE key='stock_prefs'").Scan(&prefs)
	// Missing persisted preferences are represented as absent evidence; do not
	// clone the settings package's defaults and risk silent policy divergence.
	var settings any
	if err == nil {
		if err = json.Unmarshal([]byte(prefs), &settings); err != nil {
			return nil, false, err
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}
	keys := []string{}
	for k, p := range positions {
		if p.qty.IsPositive() {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	out := []map[string]any{}
	values := []decimal.Decimal{}
	market := decimal.Zero
	complete := true
	for _, key := range keys {
		p := positions[key]
		var price, date string
		err = s.database.QueryRowContext(ctx, "SELECT close_price,quote_date FROM stock_quotes WHERE symbol=? AND quote_date<=? ORDER BY quote_date DESC LIMIT 1", p.symbol, day).Scan(&price, &date)
		item := map[string]any{"account_id": p.account, "symbol": p.symbol, "has_stop": false, "has_target": false, "quote_date": nil, "weight_pct": nil}
		value := decimal.Zero
		if err == nil {
			closePrice, e := decimal.NewFromString(price)
			if e != nil {
				return nil, false, e
			}
			// A quote before the last split is on a different share basis. Report
			// insufficient evidence rather than guessing an adjusted valuation.
			if date < p.lastSplit || !closePrice.IsPositive() {
				complete = false
			} else {
				value = p.qty.Mul(closePrice)
				market = market.Add(value)
				item["quote_date"] = date
			}
		} else if errors.Is(err, sql.ErrNoRows) {
			complete = false
		} else {
			return nil, false, err
		}
		var stop, target sql.NullString
		err = s.database.QueryRowContext(ctx, `SELECT stop_price,target_price FROM stock_position_plans WHERE account_id=? AND symbol=? AND substr(updated_at,1,10)<=?`, p.account, p.symbol, day).Scan(&stop, &target)
		if err == nil {
			item["has_stop"] = stop.Valid
			item["has_target"] = target.Valid
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, false, err
		}
		out = append(out, item)
		values = append(values, value)
	}
	net := market.Add(cash)
	var cashPct any
	if complete && net.IsPositive() {
		cashPct = cash.Div(net).Mul(decimal.NewFromInt(100)).String()
		for i := range out {
			out[i]["weight_pct"] = values[i].Div(net).Mul(decimal.NewFromInt(100)).String()
		}
	}
	state := map[string]any{"as_of": day, "positions": out, "cash_pct": cashPct, "current_preferences": settings, "quote_evidence_complete": complete, "preferences_are_current": true}
	return state, len(out) == 0 || !complete || settings == nil, nil
}
