package exporter

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"portfolio/internal/attachments"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/intraday"
	"portfolio/internal/journal"
)

func exportRequest(t *testing.T, m http.Handler, body string, status int) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", c.APIPrefix+"/export", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	m.ServeHTTP(w, r)
	if w.Code != status {
		t.Fatalf("export status %d, want %d: %s", w.Code, status, w.Body.String())
	}
	return w
}
func entries(t *testing.T, w *httptest.ResponseRecorder) map[string][]byte {
	t.Helper()
	if w.Header().Get("Content-Type") != "application/zip" {
		t.Fatal(w.Header())
	}
	raw := w.Body.Bytes()
	z, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	out := map[string][]byte{}
	for _, f := range z.File {
		if _, ok := out[f.Name]; ok {
			t.Fatalf("duplicate %s", f.Name)
		}
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		buf, err := io.ReadAll(r)
		if cerr := r.Close(); cerr != nil {
			t.Fatal(cerr)
		}
		if err != nil {
			t.Fatal(err)
		}
		out[f.Name] = buf
	}
	return out
}
func run(t *testing.T, d *sql.DB, stmt string, args ...any) {
	t.Helper()
	if _, err := d.ExecContext(context.Background(), stmt, args...); err != nil {
		t.Fatal(err)
	}
}
func fixture(t *testing.T) (*http.ServeMux, string, []byte, string) {
	t.Helper()
	root := t.TempDir()
	database, err := db.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	mux := http.NewServeMux()
	attachments.RegisterRoutes(mux, database, root)
	journal.RegisterRoutes(mux, database, root)
	RegisterRoutes(mux, database, root)
	attachment, img := uploadFixture(t, mux, 128)
	name := attachment.SHA256 + ".png"
	run(t, database, `INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,weekday,direction,trade_style,multiplier_snapshot,net_pnl,realized_r,grade,screenshot_attachment_id,setup_tags_json,notes_md) VALUES ('trade_a','wb_default_live','MES','2026-11-25','2026-11-25T08:30:00-05:00',3,'LONG','SCALP','5','123.45','1.25','A',?,'["Gap, fade"]',?)`, attachment.ID, `![paste](`+attachment.URL+`) ![external](https://example.com/api/v1/attachments/remote)`)
	run(t, database, `INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl) VALUES ('trade_b','wb_default_live','NQ','2026-11-25','2026-11-25T15:00:00Z',3,'SHORT','20','-15')`)
	run(t, database, `INSERT INTO trade_attachments (trade_id,attachment_id,category) VALUES ('trade_a',?,'ENTRY')`, attachment.ID)
	put := httptest.NewRequest("PUT", c.APIPrefix+"/journal/workbooks/wb_default_live/days/2026-11-25", strings.NewReader(fmt.Sprintf(`{"reference":{"my_chart_attachment_id":%q,"ref_chinese_translation":"测试"},"scratchpad":{"markdown":%q}}`, attachment.ID, "[sketch][sketch]\n\n[sketch]: "+attachment.URL)))
	put.Header.Set("Content-Type", "application/json")
	saved := httptest.NewRecorder()
	mux.ServeHTTP(saved, put)
	if saved.Code != 200 {
		t.Fatalf("save review: %d %s", saved.Code, saved.Body.String())
	}
	return mux, root, img, name
}
func uploadFixture(t *testing.T, mux *http.ServeMux, red uint8) (c.Attachment, []byte) {
	t.Helper()
	picture := image.NewRGBA(image.Rect(0, 0, 2, 2))
	picture.SetRGBA(0, 0, color.RGBA{R: red, A: 255})
	var img, body bytes.Buffer
	if err := png.Encode(&img, picture); err != nil {
		t.Fatal(err)
	}
	form := multipart.NewWriter(&body)
	file, err := form.CreateFormFile("file", "Chart.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Write(img.Bytes()); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", c.APIPrefix+"/attachments", &body)
	req.Header.Set("Content-Type", form.FormDataContentType())
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 201 {
		t.Fatalf("upload chart: %d %s", w.Code, w.Body.String())
	}
	var att c.Attachment
	if err := json.Unmarshal(w.Body.Bytes(), &att); err != nil {
		t.Fatal(err)
	}
	return att, img.Bytes()
}
func TestMarkdownAndNotionExport(t *testing.T) {
	mux, _, image, name := fixture(t)
	for _, format := range []string{"MARKDOWN", "NOTION"} {
		t.Run(format, func(t *testing.T) {
			out := entries(t, exportRequest(t, mux, fmt.Sprintf(`{"format":%q,"scope":"WORKBOOK","workbook_id":"wb_default_live"}`, format), 200))
			base := ""
			if format == "NOTION" {
				base = "Journal/"
			}
			if !bytes.Equal(out[base+"images/"+name], image) {
				t.Fatal("image bytes/path mismatch")
			}
			trade := string(out[base+"Trade 2026-11-25 0001.md"])
			day := string(out[base+"Daily Review 2026-11-25.md"])
			for _, line := range []string{"---\n", "date: \"2026-11-25\"", "weekday: \"Wednesday\"", "net_pnl: \"123.45\"", "realized_r: \"1.25\"", "setup_tags: [\"Gap, fade\"]", "![paste](images/" + name + ")", "https://example.com/api/v1/attachments/remote"} {
				if !strings.Contains(trade, line) {
					t.Errorf("trade missing %q: %s", line, trade)
				}
			}
			for _, line := range []string{"## 01 Overview", "## 04 Discipline", "## 06 Scratchpad", "测试", "[sketch]: images/" + name} {
				if !strings.Contains(day, line) {
					t.Errorf("day missing %q: %s", line, day)
				}
			}
			if strings.Contains(trade, "/api/v1/attachments/att_") || strings.Contains(day, "/api/v1/attachments/att_") {
				t.Fatal("local URL not rewritten")
			}
			if format != "NOTION" {
				if len(out) != 4 {
					t.Fatal("unexpected Markdown entries")
				}
				return
			}
			rows, err := csv.NewReader(bytes.NewReader(out["Journal.csv"])).ReadAll()
			if err != nil {
				t.Fatal(err)
			}
			if len(rows) != 4 || !slices.Equal(rows[0], strings.Split(columns, ",")) {
				t.Fatalf("CSV: %v", rows)
			}
			for _, row := range rows[1:] {
				if _, ok := out["Journal/"+row[0]+".md"]; !ok {
					t.Fatalf("orphaned CSV row: %v", row)
				}
			}
			if rows[1][4] != "MES" || rows[1][5] != "LONG" || rows[1][7] != "123.45" || rows[1][8] != "1.25" || rows[1][10] != "Gap, fade" {
				t.Fatalf("CSV property mismatch: %v", rows[1])
			}
		})
	}
}
func TestMultiImageGalleryAcrossJournalAndExport(t *testing.T) {
	root := t.TempDir()
	database, err := db.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	mux := http.NewServeMux()
	attachments.RegisterRoutes(mux, database, root)
	intraday.RegisterRoutes(mux, database, root)
	journal.RegisterRoutes(mux, database, root)
	RegisterRoutes(mux, database, root)
	first, fimg := uploadFixture(t, mux, 30)
	second, simg := uploadFixture(t, mux, 90)
	body := fmt.Sprintf(`{"mode":"QUICK","workbook_id":"wb_default_live","symbol":"MES","opened_at":"2026-11-25T14:30:00Z","direction":"LONG","net_pnl":"15","attachments":[{"attachment_id":%q,"caption":"Opening range","category":"HTF"},{"attachment_id":%q,"caption":"Exit replay","category":"REVIEW"}]}`, first.ID, second.ID)
	save := httptest.NewRequest("POST", c.APIPrefix+"/intraday/trades", strings.NewReader(body))
	save.Header.Set("Content-Type", "application/json")
	resp := httptest.NewRecorder()
	mux.ServeHTTP(resp, save)
	if resp.Code != http.StatusCreated {
		t.Fatalf("save trade: %d %s", resp.Code, resp.Body)
	}
	day := httptest.NewRecorder()
	mux.ServeHTTP(day, httptest.NewRequest("GET", c.APIPrefix+"/journal/workbooks/wb_default_live/days/2026-11-25", nil))
	var review c.DailyReview
	if err := json.Unmarshal(day.Body.Bytes(), &review); day.Code != 200 || err != nil || len(review.Trades) != 1 {
		t.Fatalf("journal: %d %s (%v)", day.Code, day.Body, err)
	}
	tr := review.Trades[0]
	if tr.AttachmentCount != 2 || len(tr.Attachments) != 2 || tr.Attachments[0].AttachmentID != first.ID || tr.Attachments[1].AttachmentID != second.ID {
		t.Fatalf("journal lost gallery order: %+v", tr.Attachments)
	}
	firstPath, secondPath := "images/"+first.SHA256+".png", "images/"+second.SHA256+".png"
	for _, format := range []string{"MARKDOWN", "NOTION"} {
		t.Run(format, func(t *testing.T) {
			out := entries(t, exportRequest(t, mux, fmt.Sprintf(`{"format":%q,"scope":"DAY","workbook_id":"wb_default_live","trading_day":"2026-11-25"}`, format), 200))
			prefix := ""
			if format == "NOTION" {
				prefix = "Journal/"
			}
			if !bytes.Equal(out[prefix+firstPath], fimg) || !bytes.Equal(out[prefix+secondPath], simg) {
				t.Fatal("ZIP lost image bytes")
			}
			for _, name := range []string{"Trade 2026-11-25 0001.md", "Daily Review 2026-11-25.md"} {
				md := string(out[prefix+name])
				for _, want := range []string{"[HTF] Opening range", "![HTF](" + firstPath + ")", "[REVIEW] Exit replay", "![REVIEW](" + secondPath + ")"} {
					if !strings.Contains(md, want) {
						t.Errorf("%s missing %q: %s", name, want, md)
					}
				}
			}
		})
	}
}

func TestReviewMetadataAndAIDraftsInBothFormats(t *testing.T) {
	mux, root, _, _ := fixture(t)
	database, err := db.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	run(t, database, `UPDATE trades SET notes_md=? WHERE id='trade_b'`, "手写交易心得\n\n<!-- entry-checklist -->\n{\"确认\":true}")
	run(t, database, `INSERT OR REPLACE INTO trade_review_meta(trade_id,lesson_summary_md) VALUES('trade_b','独立经验总结：先等信号')`)
	run(t, database, `UPDATE daily_reviews SET executive_summary='未确认总览',lessons_json='[{"title":"手写铁律","action":"等待信号","trade_id":"trade_b"}]' WHERE workbook_id='wb_default_live'`)
	run(t, database, `INSERT OR REPLACE INTO daily_review_meta(workbook_id,trading_day,worked_items_json,didnt_items_json,reflection_prompts_json,ai_provenance_json) VALUES('wb_default_live','2026-11-25',?,?,?,?)`,
		`[{"title":"做对的事","detail":"按计划执行","trade_id":"trade_b"}]`,
		`[{"title":"待确认失误","detail":"过早反手","trade_id":"trade_a"}]`,
		`[{"question":"为什么提前反手？","evidence":"信号未确认","trade_id":"trade_a"}]`,
		`{"overview.executive_summary":{"origin":"ai","accepted":false},"conclusion.worked_items.0":{"origin":"ai","accepted":true},"conclusion.didnt_items.0":{"origin":"ai","accepted":false},"conclusion.reflection_prompts.0":{"origin":"ai","accepted":false}}`)
	for _, format := range []string{"MARKDOWN", "NOTION"} {
		out := entries(t, exportRequest(t, mux, fmt.Sprintf(`{"format":%q,"scope":"DAY","workbook_id":"wb_default_live","trading_day":"2026-11-25"}`, format), 200))
		prefix := ""
		if format == "NOTION" {
			prefix = "Journal/"
		}
		trade := string(out[prefix+"Trade 2026-11-25 0002.md"])
		for _, want := range []string{"## 交易心得", "手写交易心得", "## 经验总结", "独立经验总结：先等信号", "<!-- entry-checklist -->", `{"确认":true}`} {
			if !strings.Contains(trade, want) {
				t.Errorf("trade missing %q: %s", want, trade)
			}
		}
		day := string(out[prefix+"Daily Review 2026-11-25.md"])
		for _, want := range []string{"#### 做对的事", "按计划执行", "#### 待确认失误", "过早反手", "关联交易 ID: `trade_b`", "今天值得想一想的事", "为什么提前反手？", "信号未确认", "手写铁律", "> [AI 草稿·未确认]\n\n未确认总览"} {
			if !strings.Contains(day, want) {
				t.Errorf("day missing %q: %s", want, day)
			}
		}
		if strings.Contains(day, draftMarker+"做对的事") || strings.Contains(day, draftMarker+"按计划执行") || strings.Contains(day, draftMarker+"手写铁律") {
			t.Fatal("human or accepted content marked as unconfirmed")
		}
	}
}

func TestExportScopesAndIntegrity(t *testing.T) {
	mux, root, _, name := fixture(t)
	day := entries(t, exportRequest(t, mux, `{"format":"MARKDOWN","scope":"DAY","workbook_id":"wb_default_live","trading_day":"2026-11-25"}`, 200))
	if len(day) != 4 {
		t.Fatalf("day len: %d", len(day))
	}
	out := entries(t, exportRequest(t, mux, `{"format":"MARKDOWN","scope":"TRADES","workbook_id":"wb_default_live","trade_ids":["trade_b","trade_a"]}`, 200))
	if len(out) != 3 {
		t.Fatalf("selected len: %d", len(out))
	}
	out = entries(t, exportRequest(t, mux, `{"format":"MARKDOWN","scope":"TRADE","workbook_id":"wb_default_live","trade_id":"trade_b"}`, 200))
	if len(out) != 1 {
		t.Fatalf("single len: %d", len(out))
	}
	exportRequest(t, mux, `{"format":"MARKDOWN","scope":"TRADES","workbook_id":"wb_default_live","trade_ids":["trade_b","missing"]}`, 404)
	exportRequest(t, mux, `{"format":"MARKDOWN","scope":"TRADES","workbook_id":"wb_default_live","trade_ids":["trade_b","trade_b"]}`, 400)
	if err := os.WriteFile(filepath.Join(root, "attachments", name), []byte("corrupted"), 0600); err != nil {
		t.Fatal(err)
	}
	w := exportRequest(t, mux, `{"format":"MARKDOWN","scope":"WORKBOOK","workbook_id":"wb_default_live"}`, 500)
	if strings.Contains(w.Header().Get("Content-Type"), "zip") {
		t.Fatal("started streaming corrupt archive")
	}
}
