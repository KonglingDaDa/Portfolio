package contracts

//go:generate go run ./cmd/gen-types -out ../../frontend/src/contracts/types.ts

import (
	"encoding/json"
	"errors"
	"regexp"
	"time"

	"github.com/shopspring/decimal"
)

var plainDecimal = regexp.MustCompile(`^[+-]?[0-9]+(\.[0-9]+)?$`)

// Decimal is exact on disk and on the wire. JSON input is plain decimal text,
// with no exponents and at most 128 characters.
type Decimal struct{ decimal.Decimal }

func (d Decimal) MarshalJSON() ([]byte, error) { return json.Marshal(d.String()) }

func (d *Decimal) UnmarshalJSON(data []byte) error {
	var raw *string
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if raw == nil || len(*raw) > 128 || !plainDecimal.MatchString(*raw) {
		return errors.New("decimal must be a plain JSON string of at most 128 characters")
	}
	n, err := decimal.NewFromString(*raw)
	if err != nil {
		return err
	}
	d.Decimal = n
	return nil
}

// Timestamp is an RFC3339 timestamp. Persist recorded instants in UTC.
type Timestamp = time.Time

// List never serializes a nil collection as null.
type List[T any] []T

func (l List[T]) MarshalJSON() ([]byte, error) {
	if l == nil {
		return []byte("[]"), nil
	}
	return json.Marshal([]T(l))
}

type ErrorCode string

const (
	CodeInvalidRequest   ErrorCode = "INVALID_REQUEST"
	CodeNotFound         ErrorCode = "NOT_FOUND"
	CodeMethodNotAllowed ErrorCode = "METHOD_NOT_ALLOWED"
	CodeNotImplemented   ErrorCode = "NOT_IMPLEMENTED"
	CodeConflict         ErrorCode = "CONFLICT"
	CodeInternal         ErrorCode = "INTERNAL"
	CodeForbidden        ErrorCode = "FORBIDDEN"
	CodeAIUnconfigured   ErrorCode = "AI_UNCONFIGURED"
	CodeUpstream         ErrorCode = "UPSTREAM_ERROR"
	CodeTimeout          ErrorCode = "TIMEOUT"
)

type APIError struct {
	Code    ErrorCode `json:"code"`
	Message string    `json:"message"`
}

type ErrorResponse struct {
	Error APIError `json:"error"`
}

type Health struct {
	Status     string `json:"status"`
	APIVersion int    `json:"api_version"`
	Version    string `json:"version"`
	InstanceID string `json:"instance_id"`
}
