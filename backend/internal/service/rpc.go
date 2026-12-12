package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/e1vens/raidscout/backend/internal/auth"
	"github.com/e1vens/raidscout/backend/internal/repository"
)

type Caller interface {
	Call(ctx context.Context, fn, role string, claims json.RawMessage, args map[string]json.RawMessage) (json.RawMessage, error)
	Health(ctx context.Context) error
}

// Error — ответ в форме PostgREST: фронт читает error.code/message/details/hint через
// supabase-js, поэтому менять форму нельзя, пока UI не меняется.
type Error struct {
	Status  int
	Code    string
	Message string
	Details string
	Hint    string
}

func (e *Error) Error() string { return e.Message }

type RPC struct {
	caller  Caller
	timeout time.Duration
	log     *slog.Logger
}

func NewRPC(caller Caller, timeout time.Duration, log *slog.Logger) *RPC {
	if log == nil {
		log = slog.Default()
	}
	return &RPC{caller: caller, timeout: timeout, log: log}
}

func (s *RPC) Health(ctx context.Context) error { return s.caller.Health(ctx) }

func (s *RPC) Invoke(ctx context.Context, tok *auth.Token, fn string, args map[string]json.RawMessage) (json.RawMessage, error) {
	if !Allowed(fn) {
		return nil, &Error{
			Status:  http.StatusNotFound,
			Code:    "PGRST202",
			Message: fmt.Sprintf("Could not find the function public.%s() in the schema cache", fn),
		}
	}

	claims, err := tok.JSON()
	if err != nil {
		return nil, &Error{Status: http.StatusInternalServerError, Code: "PGRST500", Message: "не упаковать claim'ы токена"}
	}

	if s.timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, s.timeout)
		defer cancel()
	}

	out, err := s.caller.Call(ctx, fn, tok.Role, claims, args)
	if err != nil {
		return nil, s.mapErr(ctx, fn, err)
	}
	return out, nil
}

func (s *RPC) mapErr(ctx context.Context, fn string, err error) *Error {
	switch {
	case errors.Is(err, repository.ErrNotFound):
		return &Error{Status: http.StatusNotFound, Code: "PGRST202", Message: fmt.Sprintf("Could not find the function public.%s() in the schema cache", fn)}
	case errors.Is(err, repository.ErrAmbiguous):
		return &Error{Status: http.StatusBadRequest, Code: "PGRST203", Message: err.Error(), Hint: "уточните набор параметров"}
	case errors.Is(err, repository.ErrInvalidArgs):
		return &Error{Status: http.StatusBadRequest, Code: "PGRST204", Message: err.Error()}
	case errors.Is(err, repository.ErrRoleForbidden):
		return &Error{Status: http.StatusForbidden, Code: "PGRST301", Message: err.Error()}
	case errors.Is(err, context.DeadlineExceeded):
		s.log.Error("rpc: таймаут", "fn", fn)
		return &Error{Status: http.StatusGatewayTimeout, Code: "PGRST504", Message: "запрос к базе не уложился в отведённое время"}
	}

	var dbErr *repository.DBError
	if errors.As(err, &dbErr) {
		return &Error{Status: statusForSQLState(dbErr.Code), Code: dbErr.Code, Message: dbErr.Message, Details: dbErr.Details, Hint: dbErr.Hint}
	}

	s.log.Error("rpc: внутренняя ошибка", "fn", fn, "err", err)
	return &Error{Status: http.StatusInternalServerError, Code: "PGRST500", Message: "внутренняя ошибка сервера"}
}

func statusForSQLState(code string) int {
	switch code {
	case "42501": // insufficient_privilege
		return http.StatusForbidden
	case "22023", "22P02": // invalid_parameter_value, bad text representation
		return http.StatusBadRequest
	case "23505", "23503", "23514": // unique, foreign key, check
		return http.StatusConflict
	case "P0001", "22012", "22025": // RAISE, division by zero, assertion failed
		return http.StatusBadRequest
	default:
		return http.StatusBadRequest
	}
}
