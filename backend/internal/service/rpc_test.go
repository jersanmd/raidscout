package service

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/e1vens/raidscout/backend/internal/auth"
	"github.com/e1vens/raidscout/backend/internal/repository"
)

type fakeCaller struct {
	fn     string
	role   string
	claims string
	args   map[string]json.RawMessage
	out    json.RawMessage
	err    error
}

func (f *fakeCaller) Call(ctx context.Context, fn, role string, claims json.RawMessage, args map[string]json.RawMessage) (json.RawMessage, error) {
	f.fn, f.role, f.claims, f.args = fn, role, string(claims), args
	if f.err != nil {
		return nil, f.err
	}
	if f.out == nil {
		return json.RawMessage("null"), nil
	}
	return f.out, nil
}

func (f *fakeCaller) Health(context.Context) error { return nil }

func token() *auth.Token {
	return &auth.Token{Subject: "u-1", Role: "authenticated", Claims: jwt.MapClaims{"sub": "u-1", "role": "authenticated"}}
}

func newTestRPC(c Caller) *RPC {
	return NewRPC(c, time.Second, slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError})))
}

func TestInvokePassthrough(t *testing.T) {
	t.Parallel()
	c := &fakeCaller{out: json.RawMessage(`[{"id":1}]`)}
	got, err := newTestRPC(c).Invoke(context.Background(), token(), "get_leaderboard", map[string]json.RawMessage{"p_server_id": json.RawMessage(`"s"`)})
	if err != nil {
		t.Fatalf("неожиданная ошибка: %v", err)
	}
	if string(got) != `[{"id":1}]` {
		t.Errorf("тело = %s", got)
	}
	if c.fn != "get_leaderboard" || c.role != "authenticated" {
		t.Errorf("fn/role = %s/%s", c.fn, c.role)
	}
	if !json.Valid([]byte(c.claims)) || !containsStr(c.claims, `"sub":"u-1"`) {
		t.Errorf("claim'ы переданы неверно: %s", c.claims)
	}
}

func TestInvokeBlocksFunctionsOutsideAllowlist(t *testing.T) {
	t.Parallel()
	c := &fakeCaller{}
	_, err := newTestRPC(c).Invoke(context.Background(), token(), "drop_tables", nil)
	se, ok := err.(*Error)
	if !ok {
		t.Fatalf("ошибка не переведена в HTTP-форму: %v", err)
	}
	if se.Status != http.StatusNotFound || se.Code != "PGRST202" {
		t.Errorf("статус/код = %d/%s", se.Status, se.Code)
	}
	if c.fn != "" {
		t.Error("функция вне списка дошла до базы")
	}
}

func TestAllowlistSnapshotSize(t *testing.T) {
	t.Parallel()
	// Снимок 2026-12-16: 143 имени (+kill_screenshots, request_to_join, set_join_by_request, set_party_multipliers). Список меняется только вместе с фронтом.
	if n := AllowedCount(); n != 143 {
		t.Fatalf("в списке %d функций, ожидаем 143", n)
	}
}

func TestErrorMapping(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name       string
		err        error
		wantStatus int
		wantCode   string
	}{
		{"нет в схеме", repository.ErrNotFound, http.StatusNotFound, "PGRST202"},
		{"перегрузка неоднозначна", repository.ErrAmbiguous, http.StatusBadRequest, "PGRST203"},
		{"кривые аргументы", repository.ErrInvalidArgs, http.StatusBadRequest, "PGRST204"},
		{"роль не из токена", repository.ErrRoleForbidden, http.StatusForbidden, "PGRST301"},
		{"таймаут", context.DeadlineExceeded, http.StatusGatewayTimeout, "PGRST504"},
		{"права в RLS", &repository.DBError{Code: "42501", Message: "denied"}, http.StatusForbidden, "42501"},
		{"уникальность", &repository.DBError{Code: "23505", Message: "dup"}, http.StatusConflict, "23505"},
		{"RAISE из функции", &repository.DBError{Code: "P0001", Message: "нет доступа"}, http.StatusBadRequest, "P0001"},
		{"неизвестная", errors.New("boom"), http.StatusInternalServerError, "PGRST500"},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			c := &fakeCaller{err: tt.err}
			_, err := newTestRPC(c).Invoke(context.Background(), token(), "get_leaderboard", nil)
			se, ok := err.(*Error)
			if !ok {
				t.Fatalf("ошибка не в HTTP-форме: %v", err)
			}
			if se.Status != tt.wantStatus || se.Code != tt.wantCode {
				t.Errorf("получили %d/%s, хотим %d/%s", se.Status, se.Code, tt.wantStatus, tt.wantCode)
			}
		})
	}
}

func TestDBErrorDetailsPassThrough(t *testing.T) {
	t.Parallel()
	c := &fakeCaller{err: &repository.DBError{Code: "P0001", Message: "только лидер", Details: "server_id=1", Hint: "войдите лидером"}}
	_, err := newTestRPC(c).Invoke(context.Background(), token(), "reset_member_password", nil)
	se := err.(*Error)
	if se.Details != "server_id=1" || se.Hint != "войдите лидером" {
		t.Errorf("детали потеряны: %+v", se)
	}
}

func containsStr(haystack, needle string) bool {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if haystack[i:i+len(needle)] == needle {
			return true
		}
	}
	return false
}
