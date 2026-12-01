package db

import (
	"context"
	"database/sql"
	"fmt"
)

func seedV1(ctx context.Context, tx *sql.Tx) error {
	for _, row := range [][7]string{
		{"GC", "COMEX Gold", "FUTURES", "GC", "100", "0.10", "2.50"},
		{"MGC", "Micro Gold", "FUTURES", "MGC", "10", "0.10", "0.85"},
		{"NQ", "E-mini Nasdaq-100", "FUTURES", "NQ", "20", "0.25", "2.50"},
		{"MNQ", "Micro Nasdaq-100", "FUTURES", "MNQ", "2", "0.25", "0.85"},
		{"ES", "E-mini S&P 500", "FUTURES", "ES", "50", "0.25", "2.50"},
		{"MES", "Micro S&P 500", "FUTURES", "MES", "5", "0.25", "0.85"},
		{"SPY", "SPDR S&P 500 ETF Trust", "ETF", "SPY", "1", "0.01", "1.00"},
		{"QQQ", "Invesco QQQ Trust", "ETF", "QQQ", "1", "0.01", "1.00"},
		{"NVDA", "NVIDIA", "STOCK", "NVDA", "1", "0.01", "1.00"},
		{"AAPL", "Apple", "STOCK", "AAPL", "1", "0.01", "1.00"},
	} {
		if _, err := tx.ExecContext(ctx, "INSERT INTO instruments (symbol, name, asset_class, root_symbol, multiplier, tick_size, default_fee_per_unit) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(symbol) DO NOTHING", row[0], row[1], row[2], row[3], row[4], row[5], row[6]); err != nil {
			return fmt.Errorf("instrument %s: %w", row[0], err)
		}
	}
	for _, query := range []string{
		"INSERT INTO workbooks (id, name, kind, include_in_stats) VALUES ('wb_default_live', '实盘主账本', 'LIVE', 1) ON CONFLICT(id) DO NOTHING",
		"INSERT INTO stock_accounts (id, name, currency) VALUES ('acc_us_main', '美股主账户', 'USD') ON CONFLICT(id) DO NOTHING",
	} {
		if _, err := tx.ExecContext(ctx, query); err != nil {
			return err
		}
	}
	for _, row := range [][2]string{
		{"max_daily_loss", `{"enabled":true,"threshold":"500"}`},
		{"max_single_loss", `{"enabled":true,"threshold":"300"}`},
		{"max_position_qty", `{"enabled":true,"threshold":"10"}`},
		{"max_profit_drawback_pct", `{"enabled":true,"threshold":"50"}`},
		{"max_consecutive_losses", `{"enabled":true,"threshold":"3"}`},
		{"max_daily_trades", `{"enabled":true,"threshold":"5"}`},
		{"theme", `"light"`}, {"unit", `"$"`}, {"show_stocks_section", "true"}, {"zen_mode", "false"},
	} {
		if _, err := tx.ExecContext(ctx, "INSERT INTO app_settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO NOTHING", row[0], row[1]); err != nil {
			return fmt.Errorf("setting %s: %w", row[0], err)
		}
	}
	return nil
}
