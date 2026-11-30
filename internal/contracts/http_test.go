package contracts_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
)

func TestDecimalWirePrecision(t *testing.T) {
	const exact = `"9007199254740993.1234567890123456789"`
	var value c.Decimal
	if err := json.Unmarshal([]byte(exact), &value); err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(value)
	if err != nil || string(encoded) != exact {
		t.Fatalf("got %s (%v)", encoded, err)
	}
	for _, input := range []string{`9007199254740993.12345`, `null`, `"bogus"`, `"1e2147483647"`, `"` + strings.Repeat("9", 129) + `"`} {
		if err := json.Unmarshal([]byte(input), &value); err == nil {
			t.Fatalf("accepted %s", input)
		}
	}
}

func TestWriteJSONEncodeFailureIsStructured(t *testing.T) {
	w := httptest.NewRecorder()
	c.WriteJSON(w, http.StatusOK, make(chan int))
	var got c.ErrorResponse
	if err := json.Unmarshal(w.Body.Bytes(), &got); w.Code != 500 || err != nil || got.Error.Code != c.CodeInternal {
		t.Fatalf("%d %s (%v)", w.Code, w.Body.String(), err)
	}
}

func TestDecodeJSONRejectsUnknownTrailingAndOversizeInput(t *testing.T) {
	for _, body := range []string{`{"other":"light"}`, `{"theme":"dark"}{}`, strings.Repeat(" ", 64) + "{}"} {
		r := httptest.NewRequest(http.MethodPatch, "/", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		var dst c.AppPrefsPatch
		if err := c.DecodeJSON(httptest.NewRecorder(), r, &dst, 32); err == nil {
			t.Errorf("accepted %s", body)
		}
	}
}
