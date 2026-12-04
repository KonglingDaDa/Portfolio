package ai

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"portfolio/internal/attachments"
	c "portfolio/internal/contracts"
	"portfolio/internal/memory"
)

func TestVisionRealAttachmentAndZenBlock(t *testing.T) {
	s := isolatedAI(t)
	mux := http.NewServeMux()
	attachments.RegisterRoutes(mux, s.database, s.stateDir)
	RegisterRoutes(mux, s.database, s.stateDir)
	var picture bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	if err := png.Encode(&picture, img); err != nil {
		t.Fatal(err)
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	file, err := form.CreateFormFile("file", "chart.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = file.Write(picture.Bytes()); err != nil {
		t.Fatal(err)
	}
	if err = form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", c.APIPrefix+"/attachments", &body)
	req.Header.Set("Content-Type", form.FormDataContentType())
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 201 {
		t.Fatal(w.Code, w.Body.String())
	}
	att := decodeResponse[c.Attachment](t, w.Body.Bytes())
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var request struct {
			Messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			return
		}
		var parts []struct {
			Type     string `json:"type"`
			Text     string `json:"text"`
			ImageURL struct {
				URL string `json:"url"`
			} `json:"image_url"`
		}
		if err := json.Unmarshal(request.Messages[1].Content, &parts); err != nil {
			t.Error(err)
			return
		}
		if len(parts) != 2 || parts[0].Type != "text" || parts[1].Type != "image_url" {
			t.Error("wrong multimodal format")
			return
		}
		prefix := "data:image/png;base64,"
		if !strings.HasPrefix(parts[1].ImageURL.URL, prefix) {
			t.Error("bad data URL")
			return
		}
		decoded, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(parts[1].ImageURL.URL, prefix))
		if err != nil || !bytes.Equal(decoded, picture.Bytes()) {
			t.Error("image bytes differ")
		}
		completion(w, `{"cards":[{"title":"结构图","summary":"仅描述可见结构","category":"图卡","book_name":"","chapter_ref":"","print_page":"","pdf_page":"","is_book_explicit":false,"attachment_id":null}],"warnings":[]}`)
	}))
	defer server.Close()
	configMain(t, s, server.URL, "vision-model")
	payload := `{"attachment_id":"` + att.ID + `","text":""}`
	setZen(t, s, true)
	blocked := exchange(t, mux, "POST", c.APIPrefix+"/ai/extract-pattern-card", payload, 400)
	if !strings.Contains(string(blocked), "隐私脱敏模式") || calls.Load() != 0 {
		t.Fatal("image escaped Zen")
	}
	setZen(t, s, false)
	result := decodeResponse[c.ExtractPatternCardResponse](t, exchange(t, mux, "POST", c.APIPrefix+"/ai/extract-pattern-card", payload, 200))
	if len(result.Cards) != 1 || result.Cards[0].AttachmentID == nil || *result.Cards[0].AttachmentID != att.ID || calls.Load() != 1 {
		t.Fatal(result)
	}
	exchange(t, mux, "POST", c.APIPrefix+"/ai/extract-pattern-card", `{"attachment_id":"missing"}`, 404)
	exchange(t, mux, "POST", c.APIPrefix+"/ai/extract-pattern-card", `{"text":""}`, 400)
}

func TestDayChatHTTPHistoryReasoningPrivacyAndClear(t *testing.T) {
	s := isolatedAI(t)
	addEvidenceTrade(t, s)
	_, err := memory.CreateEntry(context.Background(), s.database, c.MemoryEntryInput{Kind: c.MemoryKindBookNote, Title: "复盘纪律原书", ContentMD: "复盘纪律：按当时证据核查，不因盈亏倒推决策。"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.database.Exec(`INSERT INTO ai_runs(id,scope,workbook_id,trading_day,model,output_json,zen_redacted) VALUES('diag','DAY_DIAGNOSIS','wb_default_live','2026-06-01','fixture','{"executive_summary":"latest diagnosis marker"}',0)`); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var requests []chatRequest
	var zenRequest atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
			return
		}
		var request chatRequest
		if err = json.Unmarshal(raw, &request); err != nil {
			t.Error(err)
			return
		}
		if request.ResponseFormat != nil {
			t.Error("free chat requested structured JSON")
		}
		if zenRequest.Load() {
			for _, secret := range []string{"903.75", "2111.25", "$12345", "latest diagnosis marker", "net_pnl"} {
				if strings.Contains(string(raw), secret) {
					t.Errorf("zen leaked %s", secret)
				}
			}
		}
		if strings.Contains(string(raw), "private chain must never") {
			t.Error("reasoning replayed")
		}
		mu.Lock()
		requests = append(requests, request)
		mu.Unlock()
		completion(w, "**复盘**：先核查当时记录，再评估执行。")
	}))
	defer server.Close()
	configMain(t, s, server.URL, "fixture")
	mux := http.NewServeMux()
	RegisterRoutes(mux, s.database, s.stateDir)
	path := c.APIPrefix + "/ai/day-chat"
	query := "?workbook_id=wb_default_live&trading_day=2026-06-01"
	empty := exchange(t, mux, "GET", path+query, "", 200)
	if !strings.Contains(string(empty), `"turns":[]`) {
		t.Fatal(string(empty))
	}
	post := func(day, message string) c.DayChatTurn {
		input, _ := json.Marshal(c.DayChatRequest{WorkbookID: "wb_default_live", TradingDay: day, Message: message})
		return decodeResponse[c.DayChatTurn](t, exchange(t, mux, "POST", path, string(input), 200))
	}
	first := post("2026-06-01", "请解释复盘纪律")
	second := post("2026-06-01", "继续解释复盘纪律")
	if first.ID == second.ID || first.ReasoningSummary == "" || len(first.ReasoningSummary) > 600 || len(first.CitedTitles) == 0 {
		t.Fatal(first, second)
	}
	mu.Lock()
	a, b := requests[0], requests[1]
	mu.Unlock()
	if len(a.Messages) != 4 || len(b.Messages) != 6 {
		t.Fatal(len(a.Messages), len(b.Messages))
	}
	for i := 0; i < 3; i++ {
		if a.Messages[i] != b.Messages[i] {
			t.Errorf("unstable prefix %d", i)
		}
	}
	if !strings.Contains(a.Messages[1].Content, "latest diagnosis marker") || !strings.Contains(a.Messages[3].Content, "复盘纪律原书") || b.Messages[3].Content != first.Question || b.Messages[4].Content != first.AnswerMD {
		t.Fatal("missing context/history")
	}
	plain := decodeResponse[c.DayChatThread](t, exchange(t, mux, "GET", path+query, "", 200))
	if len(plain.Turns) != 2 || plain.ZenMode {
		t.Fatal(plain)
	}
	setZen(t, s, true)
	zenRequest.Store(true)
	hidden := decodeResponse[c.DayChatThread](t, exchange(t, mux, "GET", path+query, "", 200))
	if len(hidden.Turns) != 0 || !hidden.ZenMode {
		t.Fatal(hidden)
	}
	private := post("2026-06-01", "复盘纪律与 $12345")
	if !private.ZenRedacted || strings.Contains(private.Question, "12345") {
		t.Fatal(private)
	}
	exchange(t, mux, "DELETE", path+query, "", 204)
	var chats, diagnoses int
	if err = s.database.QueryRow("SELECT count(*) FROM ai_runs WHERE scope='DAY_CHAT'").Scan(&chats); err != nil {
		t.Fatal(err)
	}
	if err = s.database.QueryRow("SELECT count(*) FROM ai_runs WHERE scope='DAY_DIAGNOSIS'").Scan(&diagnoses); err != nil {
		t.Fatal(err)
	}
	if chats != 2 || diagnoses != 1 {
		t.Fatal("delete crossed partition", chats, diagnoses)
	}
	setZen(t, s, false)
	zenRequest.Store(false)
	post("2026-06-02", "空日如何复盘？")
	exchange(t, mux, "GET", path+"?workbook_id=missing&trading_day=2026-06-01", "", 404)
	exchange(t, mux, "DELETE", path+"?workbook_id=wb_default_live&trading_day=2026-02-30", "", 400)
	for _, message := range []string{"", strings.Repeat("x", 8001)} {
		raw, _ := json.Marshal(c.DayChatRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01", Message: message})
		exchange(t, mux, "POST", path, string(raw), 400)
	}
}

func TestChatPersistenceLatchesZenAtCommit(t *testing.T) {
	s := isolatedAI(t)
	ctx := withTaskPrivacy(context.Background())
	retainTaskZen(ctx, true)
	setZen(t, s, false)
	if err := s.chatWrite(ctx, func(_ *sql.Tx, private bool) error {
		if !private {
			t.Error("latched privacy lost")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	ctx = withTaskPrivacy(context.Background())
	setZen(t, s, true)
	if err := s.chatWrite(ctx, func(_ *sql.Tx, private bool) error {
		if !private {
			t.Error("latest database privacy ignored")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
