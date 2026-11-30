package stocks

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
	_ "time/tzdata"

	c "portfolio/internal/contracts"
)

const maxCSVRows = 20000

var csvInputs = []string{"activity_type", "symbol", "occurred_at", "qty", "price", "fee", "net_amount", "split_ratio", "notes_md"}
var headerAliases = map[string][]string{
	"activity_type": {"activity", "type", "action", "transaction_type", "activity_code"},
	"symbol":        {"ticker"}, "occurred_at": {"date", "time", "datetime", "date_time", "trade_date", "settle_date"},
	"qty": {"quantity", "shares"}, "price": {"trade_price", "t_price"}, "fee": {"commission", "fees", "ib_commission"},
	"net_amount": {"net_cash", "net", "amount"}, "split_ratio": {"ratio"}, "notes_md": {"description", "notes", "memo"},
}
var activityAliases = map[string]c.StockActivityType{"BOT": c.StockActivityTypeBuy, "SLD": c.StockActivityTypeSell, "DIV": c.StockActivityTypeDividend, "REINVEST": c.StockActivityTypeDrip, "REINVEST_DIVIDEND": c.StockActivityTypeDrip, "DEP": c.StockActivityTypeDeposit, "WITHDRAW": c.StockActivityTypeWithdrawal, "WDR": c.StockActivityTypeWithdrawal, "COMM": c.StockActivityTypeFee, "WHTAX": c.StockActivityTypeTax, "INT": c.StockActivityTypeInterest}

func normalizeHeader(v string) string {
	return strings.Join(strings.Fields(strings.NewReplacer("-", " ", "_", " ").Replace(strings.ToLower(strings.TrimSpace(v)))), "_")
}

type csvResult struct {
	c.StockCSVImportPreview
	lineNumbers []int
}

func (v *csvResult) issue(row int, field, code, message string) {
	v.Issues = append(v.Issues, c.CSVImportIssue{Row: row, Field: field, Code: code, Message: message})
}
func parseCSV(in c.StockCSVImportInput) (csvResult, error) {
	out := csvResult{}
	zone := time.UTC
	if in.DateTimeZone != nil {
		if *in.DateTimeZone == "" || *in.DateTimeZone == "Local" {
			return out, invalid("date_time_zone must be an IANA time zone")
		}
		loc, err := time.LoadLocation(*in.DateTimeZone)
		if err != nil {
			return out, invalid("Unknown date_time_zone")
		}
		zone = loc
	}
	reader := csv.NewReader(strings.NewReader(strings.TrimPrefix(in.CSV, "\ufeff")))
	reader.TrimLeadingSpace = true
	header, err := reader.Read()
	if err != nil {
		out.issue(1, "", "CSV_HEADER", "Missing or invalid CSV header")
		return out, nil
	}
	indexes, err := csvColumns(header, in.ColumnMapping)
	if err != nil {
		out.issue(1, "", "CSV_HEADER", err.Error())
		return out, nil
	}
	for {
		cells, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		out.RowCount++
		if out.RowCount > maxCSVRows {
			return out, invalid("CSV has more than 20,000 rows")
		}
		if err != nil {
			var pe *csv.ParseError
			if errors.As(err, &pe) {
				out.issue(pe.StartLine, "", "CSV_ROW", pe.Error())
				if errors.Is(err, csv.ErrFieldCount) {
					continue
				}
				break
			}
			return out, err
		}
		line, _ := reader.FieldPos(0)
		a, field, err := csvActivity(in.AccountID, zone, cells, indexes)
		if err != nil {
			out.issue(line, field, "INVALID_VALUE", err.Error())
			continue
		}
		out.Activities = append(out.Activities, a)
		out.lineNumbers = append(out.lineNumbers, line)
		out.NetAmount = dec(out.NetAmount.Add(a.NetAmount.Decimal))
	}
	if out.RowCount == 0 {
		out.issue(1, "", "EMPTY_CSV", "No activity rows")
	}
	return out, nil
}
func csvColumns(header []string, mapping map[string]string) (map[string]int, error) {
	names := map[string]int{}
	for i, raw := range header {
		key := normalizeHeader(raw)
		if key == "" {
			continue
		}
		if _, ok := names[key]; ok {
			return nil, fmt.Errorf("Duplicate CSV column %q", raw)
		}
		names[key] = i
	}
	columns := map[string]int{}
	for input, source := range mapping {
		if !slices.Contains(csvInputs, input) {
			return nil, fmt.Errorf("Unknown input field %q", input)
		}
		i, ok := names[normalizeHeader(source)]
		if !ok {
			return nil, fmt.Errorf("Mapped column %q for %s is absent", source, input)
		}
		columns[input] = i
	}
	for _, input := range csvInputs {
		if _, ok := columns[input]; ok {
			continue
		}
		for _, name := range append([]string{input}, headerAliases[input]...) {
			if i, ok := names[name]; ok {
				columns[input] = i
				break
			}
		}
	}
	for _, input := range []string{"activity_type", "occurred_at", "net_amount"} {
		if _, ok := columns[input]; !ok {
			return nil, fmt.Errorf("CSV column %s is required", input)
		}
	}
	return columns, nil
}
func csvActivity(account string, zone *time.Location, row []string, columns map[string]int) (in c.StockActivityInput, field string, err error) {
	get := func(key string) string {
		if i, ok := columns[key]; ok {
			return strings.TrimSpace(row[i])
		}
		return ""
	}
	in.AccountID = account
	in.ActivityType = c.StockActivityType(strings.ToUpper(normalizeHeader(get("activity_type"))))
	if t, ok := activityAliases[string(in.ActivityType)]; ok {
		in.ActivityType = t
	}
	if in.OccurredAt, err = csvTime(get("occurred_at"), zone); err != nil {
		return in, "occurred_at", err
	}
	if v := get("symbol"); v != "" {
		in.Symbol = &v
	}
	in.NotesMD = get("notes_md")
	for _, v := range []struct {
		name string
		dest **c.Decimal
	}{{"qty", &in.Qty}, {"price", &in.Price}, {"split_ratio", &in.SplitRatio}} {
		if raw := get(v.name); raw != "" {
			val, err := csvDecimal(raw)
			if err != nil {
				return in, v.name, err
			}
			*v.dest = &val
		}
	}
	if raw := get("fee"); raw != "" {
		if in.Fee, err = csvDecimal(raw); err != nil {
			return in, "fee", err
		}
	}
	if in.NetAmount, err = csvDecimal(get("net_amount")); err != nil {
		return in, "net_amount", err
	}
	// Common broker extracts export sell quantities/commissions with cash-flow
	// signs. Normalize only mechanical signs, never infer net cash from a fill.
	if in.ActivityType == c.StockActivityTypeSell && in.Qty != nil {
		in.Qty = ptr(in.Qty.Abs())
	}
	in.Fee = dec(in.Fee.Abs())
	return in, "activity", normalize(&in)
}
func csvDecimal(raw string) (v c.Decimal, err error) {
	if raw == "" {
		return v, errors.New("Missing decimal")
	}
	encoded, _ := json.Marshal(raw)
	err = json.Unmarshal(encoded, &v)
	return v, err
}
func csvTime(raw string, zone *time.Location) (time.Time, error) {
	if v, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return v, nil
	}
	for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02 15:04:05", "20060102;150405", time.DateOnly, "20060102", "01/02/2006"} {
		if v, err := time.ParseInLocation(layout, raw, zone); err == nil {
			return v, nil
		}
	}
	return time.Time{}, errors.New("Expected RFC3339 or a supported local date/time")
}

func (s service) importCSV(w http.ResponseWriter, r *http.Request) {
	in, err := decode[c.StockCSVImportInput](w, r, 16<<20)
	if err != nil {
		fail(w, r, err)
		return
	}
	in.Filename = strings.TrimSpace(in.Filename)
	if in.AccountID == "" || in.Filename == "" || len(in.Filename) > 512 || !sourceFormat(in.SourceFormat) {
		fail(w, r, invalid("account_id, filename and a recognized source_format are required"))
		return
	}
	parsed, err := parseCSV(*in)
	if err != nil {
		fail(w, r, err)
		return
	}
	commit := strings.HasSuffix(r.URL.Path, "/commit")
	preview, out, err := s.processImport(r.Context(), *in, parsed, commit)
	if err != nil {
		fail(w, r, err)
		return
	}
	if !commit {
		c.WriteJSON(w, 200, preview)
		return
	}
	if len(preview.Issues) > 0 {
		first := preview.Issues[0]
		fail(w, r, invalid(fmt.Sprintf("CSV row %d: %s; use preview for all issues", first.Row, first.Message)))
		return
	}
	status := 201
	if out.Duplicate {
		status = 200
	}
	c.WriteJSON(w, status, out)
}

const batchCols = `id,domain,scope_id,source_format,filename,row_count,content_sha256,created_at`

func scanBatch(row scanner) (v c.ImportBatch, err error) {
	var stamp string
	if err = row.Scan(&v.ID, &v.Domain, &v.ScopeID, &v.SourceFormat, &v.Filename, &v.RowCount, &v.ContentSHA256, &stamp); err == nil {
		v.CreatedAt, err = time.Parse(time.RFC3339Nano, stamp)
	}
	return
}
func (s service) processImport(ctx context.Context, in c.StockCSVImportInput, parsed csvResult, commit bool) (c.StockCSVImportPreview, c.StockCSVImportCommit, error) {
	preview := parsed.StockCSVImportPreview
	var out c.StockCSVImportCommit
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: !commit})
	if err != nil {
		return preview, out, err
	}
	defer tx.Rollback()
	a, err := getAccount(ctx, tx, in.AccountID)
	if err != nil {
		return preview, out, err
	}
	if a.IsArchived {
		return preview, out, conflict("Cannot import into an archived account")
	}
	hash := sha256.Sum256([]byte(in.CSV))
	digest := hex.EncodeToString(hash[:])
	if commit {
		b, e := scanBatch(tx.QueryRowContext(ctx, "SELECT "+batchCols+" FROM import_batches WHERE domain='STOCK' AND scope_id=? AND content_sha256=?", in.AccountID, digest))
		if e == nil {
			var n int
			if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM stock_activities WHERE import_batch_id=?`, b.ID).Scan(&n); err != nil {
				return preview, out, err
			}
			return c.StockCSVImportPreview{}, c.StockCSVImportCommit{Batch: b, ActivityCount: n, Duplicate: true}, nil
		}
		if !errors.Is(e, sql.ErrNoRows) {
			return preview, out, e
		}
	}
	if len(preview.Issues) > 0 && commit {
		return preview, out, nil
	}
	key, created := id("sb_"), s.now().UTC()
	pending := make([]c.StockActivity, 0, len(parsed.Activities))
	for i, input := range parsed.Activities {
		pending = append(pending, c.StockActivity{StockActivityInput: input, ID: fmt.Sprintf("sa_%s_%05d", key, i), ImportBatchID: &key, CreatedAt: created})
	}
	err = validateImport(ctx, tx, in.AccountID, pending, parsed.lineNumbers, &preview)
	if err != nil || len(preview.Issues) > 0 || !commit {
		return preview, out, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO import_batches(id,domain,scope_id,source_format,filename,row_count,content_sha256,created_at) VALUES (?,'STOCK',?,?,?,?,?,?)`, key, in.AccountID, in.SourceFormat, in.Filename, len(pending), digest, stamp(created))
	if err != nil {
		return preview, out, err
	}
	for _, item := range pending {
		if item.Symbol != nil {
			if err := ensureInstrument(ctx, tx, *item.Symbol); err != nil {
				return preview, out, err
			}
		}
		if err := insertActivity(ctx, tx, item); err != nil {
			return preview, out, err
		}
	}
	b, err := scanBatch(tx.QueryRowContext(ctx, "SELECT "+batchCols+" FROM import_batches WHERE id=?", key))
	if err != nil {
		return preview, out, err
	}
	return preview, c.StockCSVImportCommit{Batch: b, ActivityCount: len(pending)}, tx.Commit()
}

func validateImport(ctx context.Context, q queryer, account string, pending []c.StockActivity, rowNumbers []int, out *c.StockCSVImportPreview) error {
	existing, err := readActivities(ctx, q, account, false)
	if err != nil {
		return err
	}
	pendingRows := map[string]int{}
	checked := map[string]bool{}
	for i, a := range pending {
		pendingRows[a.ID] = rowNumbers[i]
		if a.Symbol == nil {
			continue
		}
		symbol := *a.Symbol
		if valid, ok := checked[symbol]; ok {
			if !valid {
				out.Issues = append(out.Issues, c.CSVImportIssue{Row: rowNumbers[i], Field: "symbol", Code: "INVALID_INSTRUMENT", Message: symbol + " is not a USD stock or ETF"})
			}
			continue
		}
		var asset c.AssetClass
		var currency string
		err := q.QueryRowContext(ctx, `SELECT asset_class,currency FROM instruments WHERE symbol=?`, symbol).Scan(&asset, &currency)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		valid := errors.Is(err, sql.ErrNoRows) || (currency == "USD" && (asset == c.AssetClassStock || asset == c.AssetClassEtf))
		checked[symbol] = valid
		if !valid {
			out.Issues = append(out.Issues, c.CSVImportIssue{Row: rowNumbers[i], Field: "symbol", Code: "INVALID_INSTRUMENT", Message: symbol + " is not a USD stock or ETF"})
		}
	}
	acts := append(existing, pending...)
	slices.SortFunc(acts, compareActivity)
	state := newLedger()
	// Stop at the first invalid sale: dependent later rows cannot be evaluated
	// without inventing shares or forming a second hypothetical ledger.
	for _, a := range acts {
		if err := state.apply(a); err != nil {
			var shortage inventoryError
			if !errors.As(err, &shortage) {
				return err
			}
			out.Issues = append(out.Issues, c.CSVImportIssue{Row: pendingRows[a.ID], Field: "qty", Code: "INSUFFICIENT_INVENTORY", Message: err.Error()})
			break
		}
	}
	return nil
}

func (s service) batches(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.QueryContext(r.Context(), "SELECT "+batchCols+" FROM import_batches WHERE domain='STOCK' ORDER BY created_at DESC,id")
	if err != nil {
		fail(w, r, err)
		return
	}
	defer rows.Close()
	var out c.List[c.ImportBatch]
	for rows.Next() {
		b, err := scanBatch(rows)
		if err != nil {
			fail(w, r, err)
			return
		}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, 200, out)
}
func (s service) rollbackBatch(w http.ResponseWriter, r *http.Request) {
	ctx, key := r.Context(), r.PathValue("id")
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		fail(w, r, err)
		return
	}
	defer tx.Rollback()
	var scope string
	err = tx.QueryRowContext(ctx, `SELECT scope_id FROM import_batches WHERE domain='STOCK' AND id=?`, key).Scan(&scope)
	if errors.Is(err, sql.ErrNoRows) {
		err = notFound("Stock import batch not found")
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT account_id FROM stock_activities WHERE import_batch_id=?`, key)
	if err != nil {
		fail(w, r, err)
		return
	}
	var accounts []string
	for rows.Next() {
		var account string
		if err = rows.Scan(&account); err != nil {
			rows.Close()
			fail(w, r, err)
			return
		}
		accounts = append(accounts, account)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		fail(w, r, err)
		return
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM stock_activities WHERE import_batch_id=?`, key)
	if err != nil {
		fail(w, r, err)
		return
	}
	count, err := res.RowsAffected()
	if err != nil {
		fail(w, r, err)
		return
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM import_batches WHERE id=? AND domain='STOCK'`, key); err != nil {
		fail(w, r, err)
		return
	}
	for _, account := range accounts {
		if err := validateLedger(ctx, tx, account); err != nil {
			fail(w, r, err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, 200, c.StockCSVImportRollback{BatchID: key, DeletedActivities: int(count)})
}
