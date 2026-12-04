package contracts

type KlineInterval string

const (
	KlineInterval1m  KlineInterval = "1m"
	KlineInterval5m  KlineInterval = "5m"
	KlineInterval15m KlineInterval = "15m"
	KlineInterval1h  KlineInterval = "1h"
	KlineInterval4h  KlineInterval = "4h"
	KlineInterval1d  KlineInterval = "1d"
)

type KlineSource string

const (
	KlineSourcePublic KlineSource = "PUBLIC"
	KlineSourceCSV    KlineSource = "CSV"
)

type KlineBar struct {
	OpenTime int64       `json:"open_time"`
	Open     Decimal     `json:"open"`
	High     Decimal     `json:"high"`
	Low      Decimal     `json:"low"`
	Close    Decimal     `json:"close"`
	Volume   *Decimal    `json:"volume,omitempty"`
	Source   KlineSource `json:"source"`
}

type EmaPoint struct {
	OpenTime int64   `json:"open_time"`
	Value    Decimal `json:"value"`
}

type KlineQuery struct {
	Symbol     string        `json:"symbol,omitempty"`
	Interval   KlineInterval `json:"interval"`
	FromTime   *Timestamp    `json:"from_time,omitempty"`
	ToTime     *Timestamp    `json:"to_time,omitempty"`
	TradingDay *string       `json:"trading_day,omitempty"`
	TradeID    *string       `json:"trade_id,omitempty"`
	AutoFetch  *bool         `json:"auto_fetch,omitempty"`
}

type KlineSeriesResponse struct {
	Symbol         string         `json:"symbol"`
	ProviderSymbol string         `json:"provider_symbol,omitempty"`
	Interval       KlineInterval  `json:"interval"`
	WindowStart    Timestamp      `json:"window_start"`
	WindowEnd      Timestamp      `json:"window_end"`
	Bars           List[KlineBar] `json:"bars"`
	EMA20          List[EmaPoint] `json:"ema20"`
	FetchNotice    string         `json:"fetch_notice,omitempty"`
}

type KlineFetchRequest struct {
	Symbol         string        `json:"symbol,omitempty"`
	ProviderSymbol *string       `json:"provider_symbol,omitempty"`
	Interval       KlineInterval `json:"interval"`
	FromTime       *Timestamp    `json:"from_time,omitempty"`
	ToTime         *Timestamp    `json:"to_time,omitempty"`
	TradingDay     *string       `json:"trading_day,omitempty"`
	TradeID        *string       `json:"trade_id,omitempty"`
}

type KlineFetchResult struct {
	Symbol         string        `json:"symbol"`
	ProviderSymbol string        `json:"provider_symbol"`
	Interval       KlineInterval `json:"interval"`
	Fetched        int           `json:"fetched"`
	Inserted       int           `json:"inserted"`
	Updated        int           `json:"updated"`
	KeptCSV        int           `json:"kept_csv"`
	FirstTime      *Timestamp    `json:"first_time,omitempty"`
	LastTime       *Timestamp    `json:"last_time,omitempty"`
	Notice         string        `json:"notice,omitempty"`
}

type KlineImportCSVRequest struct {
	Symbol       string        `json:"symbol"`
	Interval     KlineInterval `json:"interval"`
	Filename     string        `json:"filename,omitempty"`
	CSV          string        `json:"csv"`
	DateTimeZone *string       `json:"date_time_zone,omitempty"`
	OverwriteCSV *bool         `json:"overwrite_csv,omitempty"`
}

type KlineImportCSVResult struct {
	Symbol    string        `json:"symbol"`
	Interval  KlineInterval `json:"interval"`
	Parsed    int           `json:"parsed"`
	Inserted  int           `json:"inserted"`
	Updated   int           `json:"updated"`
	Skipped   int           `json:"skipped"`
	FirstTime *Timestamp    `json:"first_time,omitempty"`
	LastTime  *Timestamp    `json:"last_time,omitempty"`
}

type ExcursionBackfillRequest struct {
	WorkbookID        *string        `json:"workbook_id,omitempty"`
	TradingDay        *string        `json:"trading_day,omitempty"`
	DateFrom          *string        `json:"date_from,omitempty"`
	DateTo            *string        `json:"date_to,omitempty"`
	TradeID           *string        `json:"trade_id,omitempty"`
	Interval          *KlineInterval `json:"interval,omitempty"`
	AutoFetchPublic   *bool          `json:"auto_fetch_public,omitempty"`
	OverwriteExisting *bool          `json:"overwrite_existing,omitempty"`
}

type ExcursionBackfillItem struct {
	TradeID      string         `json:"trade_id"`
	Symbol       string         `json:"symbol"`
	Updated      bool           `json:"updated"`
	IntervalUsed *KlineInterval `json:"interval_used,omitempty"`
	BarCount     int            `json:"bar_count"`
	MAEPrice     *Decimal       `json:"mae_price,omitempty"`
	MFEPrice     *Decimal       `json:"mfe_price,omitempty"`
	MAER         *Decimal       `json:"mae_r,omitempty"`
	MFER         *Decimal       `json:"mfe_r,omitempty"`
	SkipReason   string         `json:"skip_reason,omitempty"`
}

type ExcursionBackfillResult struct {
	Evaluated int                         `json:"evaluated"`
	Updated   int                         `json:"updated"`
	Skipped   int                         `json:"skipped"`
	Items     List[ExcursionBackfillItem] `json:"items"`
}

type KlineSeriesSummary struct {
	Symbol    string        `json:"symbol"`
	Interval  KlineInterval `json:"interval"`
	BarCount  int           `json:"bar_count"`
	FirstTime Timestamp     `json:"first_time"`
	LastTime  Timestamp     `json:"last_time"`
}

type KlineStatus struct {
	SeriesCount int                      `json:"series_count"`
	TotalBars   int                      `json:"total_bars"`
	DBSizeBytes int64                    `json:"db_size_bytes"`
	Series      List[KlineSeriesSummary] `json:"series"`
}

type KlineDeleteQuery struct {
	Symbol   *string        `json:"symbol,omitempty"`
	Interval *KlineInterval `json:"interval,omitempty"`
}
