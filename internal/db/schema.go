// Package db schema DDL (kept as a Go string constant so garble -literals obfuscates it in release builds).
package db

const schema = `-- Financial values are TEXT decimals, never SQLite REAL. Optional observations
-- (e.g. no R baseline or quote yet) use NULL, not a fabricated zero.
CREATE TABLE IF NOT EXISTS instruments (
    symbol TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    asset_class TEXT NOT NULL CHECK (asset_class IN ('FUTURES','STOCK','ETF')),
    root_symbol TEXT NOT NULL,
    multiplier TEXT NOT NULL,
    tick_size TEXT NOT NULL,
    default_fee_per_unit TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS instruments_root ON instruments(root_symbol, is_active);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY NOT NULL,
    value_json TEXT NOT NULL CHECK (json_valid(value_json))
) STRICT;

CREATE TABLE IF NOT EXISTS workbooks (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('LIVE','SIM','DRILL')),
    include_in_stats INTEGER NOT NULL DEFAULT 0 CHECK (include_in_stats IN (0,1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0,1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS workbooks_order ON workbooks(is_archived, sort_order, id);

CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY NOT NULL,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png','image/jpeg','image/webp')),
    rel_path TEXT NOT NULL UNIQUE,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    sha256 TEXT NOT NULL UNIQUE CHECK (length(sha256) = 64),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE IF NOT EXISTS import_batches (
    id TEXT PRIMARY KEY NOT NULL,
    domain TEXT NOT NULL CHECK (domain IN ('INTRADAY','STOCK')),
    source_format TEXT NOT NULL,
    filename TEXT NOT NULL,
    row_count INTEGER NOT NULL CHECK (row_count >= 0),
    content_sha256 TEXT CHECK (length(content_sha256) = 64),
    scope_id TEXT NOT NULL DEFAULT '', -- target workbook/account for idempotency
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (domain, scope_id, content_sha256)
) STRICT;
CREATE INDEX IF NOT EXISTS import_batches_domain_time ON import_batches(domain, created_at);

CREATE TABLE IF NOT EXISTS trades (
    id TEXT PRIMARY KEY NOT NULL,
    workbook_id TEXT NOT NULL REFERENCES workbooks(id),
    symbol TEXT NOT NULL REFERENCES instruments(symbol),
    raw_symbol TEXT NOT NULL DEFAULT '',
    trading_day TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    closed_at TEXT,
    weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6), -- Sunday=0
    direction TEXT NOT NULL CHECK (direction IN ('LONG','SHORT')),
    trade_style TEXT NOT NULL DEFAULT 'SWING' CHECK (trade_style IN ('SWING','SCALP')),
    total_qty TEXT,
    avg_entry_price TEXT,
    avg_exit_price TEXT,
    initial_stop_price TEXT,
    target_price TEXT,
    multiplier_snapshot TEXT NOT NULL,
    gross_pnl TEXT,
    total_fees TEXT NOT NULL DEFAULT '0',
    net_pnl TEXT NOT NULL,
    initial_risk_1r TEXT,
    planned_r TEXT,
    realized_r TEXT,
    is_manual_r INTEGER NOT NULL DEFAULT 0 CHECK (is_manual_r IN (0,1)),
    mae_price TEXT,
    mfe_price TEXT,
    mae_r TEXT,
    mfe_r TEXT,
    market_cycle TEXT NOT NULL DEFAULT '',
    always_in TEXT NOT NULL DEFAULT '',
    setup_tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(setup_tags_json) AND json_type(setup_tags_json) = 'array'),
    mistake_tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(mistake_tags_json) AND json_type(mistake_tags_json) = 'array'),
    plan_adherence TEXT NOT NULL DEFAULT 'UNRATED' CHECK (plan_adherence IN ('ON_PLAN','PARTIAL','OFF_PLAN','UNRATED')),
    grade TEXT NOT NULL DEFAULT 'NONE' CHECK (grade IN ('A','B','C','F','NONE')),
    notes_md TEXT NOT NULL DEFAULT '',
    screenshot_attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL,
    import_batch_id TEXT REFERENCES import_batches(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS trades_workbook_day ON trades(workbook_id, trading_day, opened_at, id);
CREATE INDEX IF NOT EXISTS trades_day ON trades(trading_day, opened_at, id);
CREATE INDEX IF NOT EXISTS trades_symbol_day ON trades(symbol, trading_day);
CREATE INDEX IF NOT EXISTS trades_import_batch ON trades(import_batch_id);
CREATE INDEX IF NOT EXISTS trades_attachment ON trades(screenshot_attachment_id);

CREATE TABLE IF NOT EXISTS trade_executions (
    id TEXT PRIMARY KEY NOT NULL,
    trade_id TEXT NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
    executed_at TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('BUY','SELL')),
    qty TEXT NOT NULL,
    price TEXT NOT NULL,
    fee TEXT NOT NULL DEFAULT '0',
    leg_note TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0 -- preserve order at identical timestamps
) STRICT;
CREATE INDEX IF NOT EXISTS trade_executions_trade_time ON trade_executions(trade_id, executed_at, sort_order, id);

-- schema v2: trade attachments
CREATE TABLE IF NOT EXISTS trade_attachments (
    trade_id TEXT NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
    attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    category TEXT NOT NULL DEFAULT 'ENTRY' CHECK (category IN ('HTF','5M','1M','ENTRY','EXIT','REVIEW','OTHER')),
    caption TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (trade_id, attachment_id)
) STRICT;
CREATE INDEX IF NOT EXISTS trade_attachments_order ON trade_attachments(trade_id, sort_order, attachment_id);
CREATE INDEX IF NOT EXISTS trade_attachments_att ON trade_attachments(attachment_id);
-- end schema v2: trade attachments

CREATE TABLE IF NOT EXISTS daily_reviews (
    trading_day TEXT NOT NULL,
    workbook_id TEXT NOT NULL REFERENCES workbooks(id),
    daily_grade TEXT NOT NULL DEFAULT 'NONE' CHECK (daily_grade IN ('A','B','C','F','NONE')),
    grade_comment TEXT NOT NULL DEFAULT '',
    executive_summary TEXT NOT NULL DEFAULT '',
    edge_note TEXT NOT NULL DEFAULT '',
    danger_note TEXT NOT NULL DEFAULT '',
    market_phases_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(market_phases_json) AND json_type(market_phases_json) = 'array'),
    my_chart_attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL,
    ref_chart_attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL,
    ref_source_title TEXT NOT NULL DEFAULT '',
    ref_source_url TEXT NOT NULL DEFAULT '',
    ref_english_text TEXT NOT NULL DEFAULT '',
    ref_chinese_translation TEXT NOT NULL DEFAULT '',
    execution_notes_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(execution_notes_json) AND json_type(execution_notes_json) = 'array'),
    what_worked_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(what_worked_json) AND json_type(what_worked_json) = 'array'),
    what_didnt_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(what_didnt_json) AND json_type(what_didnt_json) = 'array'),
    lessons_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(lessons_json) AND json_type(lessons_json) = 'array'),
    linked_pattern_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(linked_pattern_ids_json) AND json_type(linked_pattern_ids_json) = 'array'),
    scratchpad_md TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (workbook_id, trading_day)
) STRICT;
CREATE INDEX IF NOT EXISTS daily_reviews_day ON daily_reviews(trading_day);
CREATE INDEX IF NOT EXISTS daily_reviews_my_chart ON daily_reviews(my_chart_attachment_id);
CREATE INDEX IF NOT EXISTS daily_reviews_ref_chart ON daily_reviews(ref_chart_attachment_id);

CREATE TABLE IF NOT EXISTS pattern_cards (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    book_name TEXT NOT NULL DEFAULT '',
    chapter_ref TEXT NOT NULL DEFAULT '',
    print_page TEXT NOT NULL DEFAULT '',
    pdf_page TEXT NOT NULL DEFAULT '',
    is_book_explicit INTEGER NOT NULL DEFAULT 0 CHECK (is_book_explicit IN (0,1)),
    attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS pattern_cards_category ON pattern_cards(category, title);
CREATE INDEX IF NOT EXISTS pattern_cards_attachment ON pattern_cards(attachment_id);

CREATE TABLE IF NOT EXISTS stock_accounts (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0,1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE IF NOT EXISTS stock_activities (
    id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL REFERENCES stock_accounts(id),
    symbol TEXT REFERENCES instruments(symbol),
    activity_type TEXT NOT NULL CHECK (activity_type IN ('BUY','SELL','DIVIDEND','DRIP','SPLIT','DEPOSIT','WITHDRAWAL','FEE','TAX','INTEREST')),
    occurred_at TEXT NOT NULL,
    qty TEXT,
    price TEXT,
    fee TEXT NOT NULL DEFAULT '0',
    net_amount TEXT NOT NULL, -- signed cash change in the account currency
    split_ratio TEXT,        -- new shares per old share as a decimal
    notes_md TEXT NOT NULL DEFAULT '',
    import_batch_id TEXT REFERENCES import_batches(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS stock_activities_account_time ON stock_activities(account_id, occurred_at, id);
CREATE INDEX IF NOT EXISTS stock_activities_symbol_time ON stock_activities(symbol, occurred_at);
CREATE INDEX IF NOT EXISTS stock_activities_import_batch ON stock_activities(import_batch_id);

CREATE TABLE IF NOT EXISTS stock_quotes (
    symbol TEXT NOT NULL REFERENCES instruments(symbol),
    quote_date TEXT NOT NULL,
    close_price TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    source TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (symbol, quote_date)
) STRICT;

CREATE TABLE IF NOT EXISTS stock_position_plans (
    account_id TEXT NOT NULL REFERENCES stock_accounts(id),
    symbol TEXT NOT NULL REFERENCES instruments(symbol),
    stop_price TEXT,
    target_price TEXT,
    notes_md TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (account_id, symbol)
) STRICT;
CREATE INDEX IF NOT EXISTS stock_position_plans_symbol ON stock_position_plans(symbol);

-- schema v3: journal review extensions, ai runs, and memory store
CREATE TABLE IF NOT EXISTS trade_review_meta (
    trade_id TEXT PRIMARY KEY NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    lesson_summary_md TEXT NOT NULL DEFAULT '',
    signal_bar_quality TEXT NOT NULL DEFAULT '',
    entry_order_type TEXT NOT NULL DEFAULT '',
    open_type TEXT NOT NULL DEFAULT '',
    ref_aligned INTEGER NOT NULL DEFAULT 0 CHECK (ref_aligned IN (-1,0,1)),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE IF NOT EXISTS daily_review_meta (
    workbook_id TEXT NOT NULL REFERENCES workbooks(id),
    trading_day TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    worked_items_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(worked_items_json) AND json_type(worked_items_json) = 'array'),
    didnt_items_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(didnt_items_json) AND json_type(didnt_items_json) = 'array'),
    reflection_prompts_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(reflection_prompts_json) AND json_type(reflection_prompts_json) = 'array'),
    ai_provenance_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(ai_provenance_json) AND json_type(ai_provenance_json) = 'object'),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (workbook_id, trading_day)
) STRICT;
CREATE INDEX IF NOT EXISTS daily_review_meta_day ON daily_review_meta(trading_day);

CREATE TABLE IF NOT EXISTS ai_runs (
    id TEXT PRIMARY KEY NOT NULL,
    scope TEXT NOT NULL,
    workbook_id TEXT REFERENCES workbooks(id) ON DELETE CASCADE,
    trading_day TEXT NOT NULL DEFAULT '',
    trade_id TEXT REFERENCES trades(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    prompt_version TEXT NOT NULL DEFAULT 'v2',
    evidence_hash TEXT NOT NULL DEFAULT '',
    zen_redacted INTEGER NOT NULL DEFAULT 0 CHECK (zen_redacted IN (0,1)),
    output_json TEXT NOT NULL CHECK (json_valid(output_json)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS ai_runs_lookup ON ai_runs(workbook_id, trading_day, scope, created_at);
CREATE INDEX IF NOT EXISTS ai_runs_trade ON ai_runs(trade_id, created_at);

CREATE TABLE IF NOT EXISTS memory_entries (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('BOOK_NOTE','EPISODE','HABIT_TREND','MACRO_EVENT')),
    workbook_id TEXT REFERENCES workbooks(id) ON DELETE CASCADE,
    topic_key TEXT NOT NULL DEFAULT '',
    source_type TEXT NOT NULL DEFAULT '',
    source_id TEXT NOT NULL DEFAULT '',
    source_revision INTEGER NOT NULL DEFAULT 0,
    trading_day TEXT NOT NULL DEFAULT '',
    symbol TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    content_md TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json) AND json_type(tags_json) = 'array'),
    cjk_tokens TEXT NOT NULL DEFAULT '',
    embedding_model TEXT NOT NULL DEFAULT '',
    embedding_dims INTEGER NOT NULL DEFAULT 0 CHECK (embedding_dims >= 0),
    embedding_blob BLOB,
    content_sha256 TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS memory_entries_kind_day ON memory_entries(kind, trading_day, id);
CREATE INDEX IF NOT EXISTS memory_entries_source ON memory_entries(source_type, source_id);
CREATE INDEX IF NOT EXISTS memory_entries_topic ON memory_entries(workbook_id, topic_key);
-- end schema v3: journal review extensions, ai runs, and memory store

-- schema v4: trade close outcomes
CREATE TABLE IF NOT EXISTS trade_close_outcomes (
    trade_id TEXT PRIMARY KEY NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
    close_outcome TEXT NOT NULL CHECK (close_outcome IN ('TAKE_PROFIT','TRAIL_PROFIT','TRAIL_LOSS','STOP_LOSS','BREAKEVEN')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
-- end schema v4: trade close outcomes
`
