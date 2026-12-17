package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/e1vens/raidscout/backend/internal/auth"
	"github.com/e1vens/raidscout/backend/internal/service"
)

const testSecret = "unit-test-secret"

type fakeInvoker struct {
	fn   string
	role string
	body json.RawMessage
	err  error
	dbOK bool
}

func (f *fakeInvoker) Invoke(ctx context.Context, tok *auth.Token, fn string, args map[string]json.RawMessage) (json.RawMessage, error) {
	f.fn, f.role = fn, tok.Role
	f.body, _ = json.Marshal(args)
	if f.err != nil {
		return nil, f.err
	}
	return json.RawMessage(`[{"ok":true}]`), nil
}

func (f *fakeInvoker) Health(context.Context) error {
	if f.dbOK {
		return nil
	}
	return errors.New("база лежит")
}

func newServer(inv Invoker) http.Handler {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	return New(inv, auth.NewVerifier(testSecret, "authenticated,anon"), log).Handler()
}

func signedToken(t *testing.T, claims jwt.MapClaims) string {
	t.Helper()
	claims["exp"] = time.Now().Add(time.Hour).Unix()
	raw, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(testSecret))
	if err != nil {
		t.Fatalf("подпись: %v", err)
	}
	return raw
}

func TestHealthz(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(newServer(&fakeInvoker{dbOK: true}))
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatalf("запрос: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Errorf("статус %d", resp.StatusCode)
	}
	if resp.Header.Get("X-Request-Id") == "" {
		t.Error("нет X-Request-Id")
	}
}

func TestHealthzWhenDBDown(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(newServer(&fakeInvoker{}))
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatalf("запрос: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("статус %d, хотим 503", resp.StatusCode)
	}
}

func TestRPCRequiresValidToken(t *testing.T) {
	t.Parallel()
	inv := &fakeInvoker{dbOK: true}
	h := newServer(inv)

	cases := []struct {
		name   string
		header string
	}{
		{"без заголовка", ""},
		{"не Bearer", "ApiKey abc"},
		{"мусор вместо токена", "Bearer abc"},
		{"подписан чужим секретом", "Bearer a.b.c"},
	}
	for _, tt := range cases {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			req := httptest.NewRequest(http.MethodPost, "/rest/v1/rpc/get_leaderboard", strings.NewReader(`{}`))
			if tt.header != "" {
				req.Header.Set("Authorization", tt.header)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusUnauthorized {
				t.Errorf("статус %d, хотим 401: %s", rec.Code, rec.Body.String())
			}
			if inv.fn != "" {
				t.Error("до инвокера дошло без токена")
			}
		})
	}
}

func TestRPCSuccess(t *testing.T) {
	t.Parallel()
	inv := &fakeInvoker{dbOK: true}
	h := newServer(inv)

	req := httptest.NewRequest(http.MethodPost, "/rest/v1/rpc/get_leaderboard", strings.NewReader(`{"p_server_id":"s-1"}`))
	req.Header.Set("Authorization", "Bearer "+signedToken(t, jwt.MapClaims{"role": "authenticated", "aud": "authenticated", "sub": "u-1"}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("статус %d: %s", rec.Code, rec.Body.String())
	}
	if got := rec.Body.String(); got != `[{"ok":true}]` {
		t.Errorf("тело = %s", got)
	}
	if inv.fn != "get_leaderboard" || inv.role != "authenticated" {
		t.Errorf("fn/role = %s/%s", inv.fn, inv.role)
	}
	if !strings.Contains(string(inv.body), `"p_server_id":"s-1"`) {
		t.Errorf("аргументы дошли неверно: %s", inv.body)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Errorf("Content-Type = %s", ct)
	}
}

func TestRPCEmptyBodyMeansNoArgs(t *testing.T) {
	t.Parallel()
	inv := &fakeInvoker{dbOK: true}
	h := newServer(inv)
	req := httptest.NewRequest(http.MethodPost, "/rpc/get_server_time", nil)
	req.Header.Set("Authorization", "Bearer "+signedToken(t, jwt.MapClaims{"role": "anon", "aud": "anon"}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("статус %d: %s", rec.Code, rec.Body.String())
	}
	if string(inv.body) != "{}" {
		t.Errorf("аргументы = %s, хотим {}", inv.body)
	}
	if inv.role != "anon" {
		t.Errorf("role = %s", inv.role)
	}
}

func TestRPCBadJSONBody(t *testing.T) {
	t.Parallel()
	h := newServer(&fakeInvoker{dbOK: true})
	req := httptest.NewRequest(http.MethodPost, "/rpc/get_server_time", strings.NewReader(`не json`))
	req.Header.Set("Authorization", "Bearer "+signedToken(t, jwt.MapClaims{"role": "authenticated", "aud": "authenticated"}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("статус %d, хотим 400", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "PGRST102") {
		t.Errorf("нет кода ошибки: %s", rec.Body.String())
	}
}

func TestRPCMapsServiceError(t *testing.T) {
	t.Parallel()
	h := newServer(&fakeInvoker{dbOK: true, err: &service.Error{Status: http.StatusConflict, Code: "23505", Message: "уже есть"}})
	req := httptest.NewRequest(http.MethodPost, "/rpc/place_bid", strings.NewReader(`{}`))
	req.Header.Set("Authorization", "Bearer "+signedToken(t, jwt.MapClaims{"role": "authenticated", "aud": "authenticated"}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusConflict {
		t.Errorf("статус %d", rec.Code)
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("тело не JSON: %s", rec.Body.String())
	}
	if body["code"] != "23505" || body["message"] != "уже есть" {
		t.Errorf("форма ошибки сломана: %+v", body)
	}
}

func TestUnknownPath(t *testing.T) {
	t.Parallel()
	h := newServer(&fakeInvoker{dbOK: true})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/rest/v1/something", nil))
	if rec.Code != http.StatusNotFound {
		t.Errorf("статус %d", rec.Code)
	}
}
