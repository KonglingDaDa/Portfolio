package marketdata

import (
	"context"
	"encoding/csv"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	c "portfolio/internal/contracts"
)

func parseTime(raw string, loc *time.Location) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if len(raw) == 10 || len(raw) == 13 {
		if n, err := strconv.ParseInt(raw, 10, 64); err == nil {
			if len(raw) == 13 {
				n /= 1000
			}
			return time.Unix(n, 0).UTC(), nil
		}
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05Z07:00", "2006-01-02T15:04:05-0700", "2006-01-02 15:04:05-0700"} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t.UTC(), nil
		}
	}
	for _, layout := range []string{"2006-01-02 15:04:05", "2006-01-02 15:04", "2006-01-02T15:04:05", "2006-01-02T15:04", "2006.01.02 15:04:05", "2006/01/02 15:04:05", "01/02/2006 15:04", "01/02/2006 15:04:05", "2006-01-02"} {
		if t, err := time.ParseInLocation(layout, raw, loc); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, invalid("无法解析 K 线时间：" + raw)
}
func (e *Engine) ImportCSV(ctx context.Context, in c.KlineImportCSVRequest) (c.KlineImportCSVResult, error) {
	out := c.KlineImportCSVResult{Interval: in.Interval}
	if err := checkInterval(in.Interval); err != nil {
		return out, err
	}
	symbol, _, err := e.normalize(ctx, in.Symbol)
	if err != nil {
		return out, err
	}
	out.Symbol = symbol
	if len(in.CSV) > maxCSVBytes {
		return out, invalid("CSV 超过 16 MiB")
	}
	zone := "America/New_York"
	if in.DateTimeZone != nil {
		zone = *in.DateTimeZone
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		return out, invalid("无效 date_time_zone")
	}
	raw := strings.TrimPrefix(in.CSV, "\ufeff")
	header, _, _ := strings.Cut(raw, "\n")
	delimiter := ','
	for _, d := range []rune{'\t', ';'} {
		if strings.Count(header, string(d)) > strings.Count(header, string(delimiter)) {
			delimiter = d
		}
	}
	reader := csv.NewReader(strings.NewReader(raw))
	reader.Comma = delimiter
	reader.TrimLeadingSpace = true
	columns, err := reader.Read()
	if err != nil {
		return out, invalid("CSV 缺少有效表头")
	}
	fields := map[string]int{}
	for i, s := range columns {
		key := strings.ToLower(strings.Trim(strings.TrimSpace(s), "<>"))
		if _, exists := fields[key]; exists {
			return out, invalid("CSV 表头重复：" + key)
		}
		fields[key] = i
	}
	for _, key := range []string{"open", "high", "low", "close"} {
		if _, ok := fields[key]; !ok {
			return out, invalid("CSV 缺少列：" + key)
		}
	}
	timeKey := ""
	for _, key := range []string{"timestamp", "datetime", "date", "time"} {
		if _, ok := fields[key]; ok {
			timeKey = key
			break
		}
	}
	if timeKey == "" {
		return out, invalid("CSV 缺少时间列")
	}
	volumeKey := ""
	for _, key := range []string{"volume", "vol", "tickvol"} {
		if _, ok := fields[key]; ok {
			volumeKey = key
			break
		}
	}
	bars := []c.KlineBar{}
	for line := 2; ; line++ {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		record, err := reader.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return out, invalid(fmt.Sprintf("CSV 第 %d 行：%v", line, err))
		}
		if len(bars) >= maxCSVRows {
			return out, invalid("CSV 超过 200,000 行")
		}
		get := func(key string) string { return strings.TrimSpace(record[fields[key]]) }
		rawTime := get(timeKey)
		if timeKey == "date" {
			if _, ok := fields["time"]; ok {
				rawTime += " " + get("time")
			}
		}
		t, err := parseTime(rawTime, loc)
		if err != nil {
			return out, invalid(fmt.Sprintf("CSV 第 %d 行：%v", line, err))
		}
		b := c.KlineBar{OpenTime: t.Unix(), Source: c.KlineSourceCSV}
		for j, key := range []string{"open", "high", "low", "close"} {
			d, err := parseDecimal(get(key))
			if err != nil {
				return out, invalid(fmt.Sprintf("CSV 第 %d 行 %s：%v", line, key, err))
			}
			switch j {
			case 0:
				b.Open = dec(d)
			case 1:
				b.High = dec(d)
			case 2:
				b.Low = dec(d)
			case 3:
				b.Close = dec(d)
			}
		}
		if volumeKey != "" && get(volumeKey) != "" {
			d, err := parseDecimal(get(volumeKey))
			if err != nil {
				return out, invalid(fmt.Sprintf("CSV 第 %d 行成交量：%v", line, err))
			}
			b.Volume = decPtr(d)
		}
		if err := validateBar(b); err != nil {
			return out, invalid(fmt.Sprintf("CSV 第 %d 行：%v", line, err))
		}
		bars = append(bars, b)
		if out.FirstTime == nil || t.Before(*out.FirstTime) {
			v := t
			out.FirstTime = &v
		}
		if out.LastTime == nil || t.After(*out.LastTime) {
			v := t
			out.LastTime = &v
		}
	}
	if len(bars) == 0 {
		return out, invalid("CSV 没有行情记录")
	}
	counts, err := e.store(ctx, symbol, in.Interval, bars, c.KlineSourceCSV, in.OverwriteCSV != nil && *in.OverwriteCSV)
	if err != nil {
		return out, err
	}
	out.Parsed = len(bars)
	out.Inserted = counts.inserted
	out.Updated = counts.updated
	out.Skipped = counts.skipped
	return out, nil
}
