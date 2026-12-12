package e2e

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/e1vens/raidscout/backend/internal/auth"
	"github.com/e1vens/raidscout/backend/internal/repository"
	"github.com/e1vens/raidscout/backend/internal/service"
	"github.com/e1vens/raidscout/backend/internal/transport/httpapi"
)

// Прогон требует живой Postgres с фикстурой:
//
//	docker run -d --name raidscout-api-probe -e POSTGRES_PASSWORD=probe -e POSTGRES_DB=probe -p 55432:5432 postgres:17-alpine
//	$env:RAIDSCOUT_TEST_DATABASE_URL = "postgres://postgres:probe@127.0.0.1:55432/probe?sslmode=disable"
//	go test ./... -count=1
//
// Без переменной окружения эти тесты пропускаются: флаг здесь не используем,
// иначе `go test ./...` падает в пакетах, где флаг не объявлен.
func dsn() string { return os.Getenv("RAIDSCOUT_TEST_DATABASE_URL") }

const jwtSecret = "e2e-secret"

var (
	fixtureOnce sync.Once
	fixtureErr  error
)

func loadFixture(t *testing.T) {
	t.Helper()
	fixtureOnce.Do(func() {
		raw, err := os.ReadFile(filepath.Join("..", "..", "testdata", "rls_fixture.sql"))
		if err != nil {
			fixtureErr = err
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		cfg, err := pgxpool.ParseConfig(dsn())
		if err != nil {
			fixtureErr = err
			return
		}
		// простой протокол: фикстура — это несколько операторов одним текстом
		cfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeSimpleProtocol
		pool, err := pgxpool.NewWithConfig(ctx, cfg)
		if err != nil {
			fixtureErr = err
			return
		}
		defer pool.Close()
		_, fixtureErr = pool.Exec(ctx, string(raw))
	})
	if fixtureErr != nil {
		t.Fatalf("фикстура не загружена: %v", fixtureErr)
	}
}

func newDB(t *testing.T, maxConns int32) *repository.Postgres {
	t.Helper()
	if dsn() == "" {
		t.Skip("нужен -dsn с Postgres, иначе интеграционная часть не выполняется")
	}
	loadFixture(t)
	db, err := repository.New(context.Background(), dsn(), maxConns)
	if err != nil {
		t.Fatalf("подключение: %v", err)
	}
	t.Cleanup(db.Close)
	return db
}

func claims(t *testing.T, sub, role string) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(map[string]string{"sub": sub, "role": role})
	if err != nil {
		t.Fatalf("claim'ы: %v", err)
	}
	return raw
}

func callAs(t *testing.T, db *repository.Postgres, fn, sub, role string, args map[string]json.RawMessage) (json.RawMessage, error) {
	t.Helper()
	return db.Call(context.Background(), fn, role, claims(t, sub, role), args)
}

func rows(t *testing.T, raw json.RawMessage) []map[string]any {
	t.Helper()
	var out []map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("ожидался массив объектов, получили %s: %v", raw, err)
	}
	return out
}

func idsOf(list []map[string]any) []string {
	out := make([]string, 0, len(list))
	for _, m := range list {
		if id, ok := m["id"].(string); ok {
			out = append(out, id)
		}
	}
	return out
}

func quietLog() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

// Главный тест всей схемы: изоляция кланов делает база, а не код Go.
func TestRLSIsolatesClans(t *testing.T) {
	db := newDB(t, 4)

	a, err := callAs(t, db, "probe_members", "sub-a", "authenticated", nil)
	if err != nil {
		t.Fatalf("вызов для sub-a: %v", err)
	}
	if got := idsOf(rows(t, a)); strings.Join(got, ",") != "m1,m2" {
		t.Errorf("sub-a видит %v, хотим m1,m2", got)
	}

	b, err := callAs(t, db, "probe_members", "sub-b", "authenticated", nil)
	if err != nil {
		t.Fatalf("вызов для sub-b: %v", err)
	}
	if got := idsOf(rows(t, b)); strings.Join(got, ",") != "m3" {
		t.Errorf("sub-b видит %v, хотим m3", got)
	}
}

func TestAnonSeesNothing(t *testing.T) {
	db := newDB(t, 4)
	raw, err := callAs(t, db, "probe_members", "", "anon", nil)
	if err != nil {
		t.Fatalf("вызов анонима: %v", err)
	}
	if string(raw) != "[]" {
		t.Errorf("аноним получил %s, хотим пустой массив", raw)
	}
}

func TestScalarAndSetShapes(t *testing.T) {
	db := newDB(t, 4)

	greet, err := callAs(t, db, "probe_greet", "sub-a", "authenticated", map[string]json.RawMessage{"p_name": json.RawMessage(`"AES"`)})
	if err != nil {
		t.Fatalf("скаляр: %v", err)
	}
	if string(greet) != `"hello AES"` {
		t.Errorf("скаляр = %s", greet)
	}

	nick, err := callAs(t, db, "probe_nicknames", "sub-a", "authenticated", nil)
	if err != nil {
		t.Fatalf("SETOF скаляра: %v", err)
	}
	// jsonb в тексте Postgres ставит пробел после запятой — сравниваем разобранное, а не строку
	var names []string
	if err := json.Unmarshal(nick, &names); err != nil {
		t.Fatalf("SETOF = %s: %v", nick, err)
	}
	if strings.Join(names, ",") != "Healer,Warrior" {
		t.Errorf("SETOF = %v, хотим только клан sub-a", names)
	}

	empty, err := callAs(t, db, "probe_empty_set", "sub-a", "authenticated", nil)
	if err != nil {
		t.Fatalf("пустой набор: %v", err)
	}
	if string(empty) != "[]" {
		t.Errorf("пустой набор = %s, хотим []", empty)
	}
}

func TestDefaultsAndTypes(t *testing.T) {
	db := newDB(t, 4)

	partial, err := callAs(t, db, "probe_defaults", "sub-a", "authenticated", map[string]json.RawMessage{"p_a": json.RawMessage(`"x"`)})
	if err != nil {
		t.Fatalf("частичный набор аргументов: %v", err)
	}
	var p map[string]any
	if err := json.Unmarshal(partial, &p); err != nil {
		t.Fatalf("тело %s: %v", partial, err)
	}
	if p["b"] != float64(7) || p["seed"] != true {
		t.Errorf("дефолты не применились: %s", partial)
	}

	full, err := callAs(t, db, "probe_types", "sub-a", "authenticated", map[string]json.RawMessage{
		"p_tags":   json.RawMessage(`["main","alt"]`),
		"p_id":     json.RawMessage(`"11111111-1111-1111-1111-111111111111"`),
		"p_amount": json.RawMessage(`12.5`),
	})
	if err != nil {
		t.Fatalf("массив/uuid/numeric: %v", err)
	}
	var f map[string]any
	if err := json.Unmarshal(full, &f); err != nil {
		t.Fatalf("тело %s: %v", full, err)
	}
	tags, _ := f["tags"].([]any)
	if len(tags) != 2 || tags[0] != "main" || f["amount"] != "12.5" {
		t.Errorf("типы переданы неверно: %s", full)
	}
}

func TestOutParamsAndVoid(t *testing.T) {
	db := newDB(t, 4)

	own, err := callAs(t, db, "probe_out", "sub-a", "authenticated", map[string]json.RawMessage{"p_id": json.RawMessage(`"aes"`)})
	if err != nil {
		t.Fatalf("OUT-параметры: %v", err)
	}
	var o map[string]any
	if err := json.Unmarshal(own, &o); err != nil {
		t.Fatalf("тело %s: %v", own, err)
	}
	if o["v_name"] != "AES" {
		t.Errorf("OUT = %s", own)
	}

	foreign, err := callAs(t, db, "probe_out", "sub-b", "authenticated", map[string]json.RawMessage{"p_id": json.RawMessage(`"aes"`)})
	if err != nil {
		t.Fatalf("чужой клан: %v", err)
	}
	if string(foreign) != "null" {
		t.Errorf("чужой клан получил %s, хотим null", foreign)
	}

	void, err := callAs(t, db, "probe_void", "sub-a", "authenticated", nil)
	if err != nil {
		t.Fatalf("void: %v", err)
	}
	if string(void) != "null" {
		t.Errorf("void = %s, хотим null", void)
	}
}

func TestOverloadsAndBadArgs(t *testing.T) {
	db := newDB(t, 4)

	one, err := callAs(t, db, "probe_overload", "sub-a", "authenticated", map[string]json.RawMessage{"p_id": json.RawMessage(`"x"`)})
	if err != nil {
		t.Fatalf("перегрузка с одним аргументом: %v", err)
	}
	if string(one) != `"by-id:x"` {
		t.Errorf("перегрузка = %s", one)
	}

	two, err := callAs(t, db, "probe_overload", "sub-a", "authenticated", map[string]json.RawMessage{
		"p_id": json.RawMessage(`"x"`), "p_extra": json.RawMessage(`2`),
	})
	if err != nil {
		t.Fatalf("перегрузка с двумя аргументами: %v", err)
	}
	if string(two) != `"with-extra:x:2"` {
		t.Errorf("перегрузка = %s", two)
	}

	_, err = callAs(t, db, "probe_overload", "sub-a", "authenticated", map[string]json.RawMessage{"nope": json.RawMessage(`1`)})
	if !errors.Is(err, repository.ErrInvalidArgs) {
		t.Errorf("неизвестный аргумент дал %v, хотим ErrInvalidArgs", err)
	}
}

func TestMixedCaseName(t *testing.T) {
	db := newDB(t, 4)
	raw, err := callAs(t, db, "probe_MixedCase", "sub-a", "authenticated", nil)
	if err != nil {
		t.Fatalf("имя в разные регистры: %v", err)
	}
	if string(raw) != `"mixed"` {
		t.Errorf("результат = %s", raw)
	}
}

func TestErrorsFromDatabase(t *testing.T) {
	db := newDB(t, 4)

	_, err := callAs(t, db, "probe_denied", "sub-a", "authenticated", nil)
	var dbErr *repository.DBError
	if !errors.As(err, &dbErr) {
		t.Fatalf("ошибка прав не дошла как DBError: %v", err)
	}
	if dbErr.Code != "42501" {
		t.Errorf("код = %s, хотим 42501", dbErr.Code)
	}

	_, err = callAs(t, db, "probe_biz_error", "sub-a", "authenticated", nil)
	dbErr = nil
	if !errors.As(err, &dbErr) {
		t.Fatalf("RAISE не дошёл как DBError: %v", err)
	}
	if dbErr.Code != "P0001" || dbErr.Message != "уже открыта отметка" || dbErr.Hint != "закрой предыдущую" {
		t.Errorf("тело ошибки потеряно: %+v", dbErr)
	}

	if _, err = callAs(t, db, "probe_missing", "sub-a", "authenticated", nil); !errors.Is(err, repository.ErrNotFound) {
		t.Errorf("несуществующая функция дала %v, хотим ErrNotFound", err)
	}
}

func TestRoleFromOutsideAllowlistRejected(t *testing.T) {
	db := newDB(t, 4)
	_, err := db.Call(context.Background(), "probe_greet", "postgres", claims(t, "sub-a", "postgres"), nil)
	if !errors.Is(err, repository.ErrRoleForbidden) {
		t.Errorf("роль postgres прошла: %v", err)
	}
}

// Пул из одного соединения: если set local не изолирован, второй вызов унаследует чужие claim'ы.
func TestClaimsDoNotLeakAcrossPooledConnection(t *testing.T) {
	db := newDB(t, 1)
	for i := 0; i < 6; i++ {
		sub, want := "sub-a", "m1,m2"
		if i%2 == 1 {
			sub, want = "sub-b", "m3"
		}
		raw, err := callAs(t, db, "probe_members", sub, "authenticated", nil)
		if err != nil {
			t.Fatalf("итерация %d: %v", i, err)
		}
		if got := strings.Join(idsOf(rows(t, raw)), ","); got != want {
			t.Fatalf("итерация %d для %s: получили %s, хотим %s", i, sub, got, want)
		}
	}
}

func TestServiceBlocksFunctionOutsideAllowlist(t *testing.T) {
	db := newDB(t, 4)
	rpc := service.NewRPC(db, 10*time.Second, quietLog())
	tok := &auth.Token{Subject: "sub-a", Role: "authenticated", Claims: jwt.MapClaims{"sub": "sub-a", "role": "authenticated"}}

	_, err := rpc.Invoke(context.Background(), tok, "probe_forbidden", nil)
	se, ok := err.(*service.Error)
	if !ok || se.Status != http.StatusNotFound {
		t.Fatalf("функция вне списка вернулась как %v", err)
	}
	// если бы до базы дошло, функция вернула бы "sekret"
	if raw, e2 := callAs(t, db, "probe_forbidden", "sub-a", "authenticated", nil); e2 != nil || string(raw) != `"sekret"` {
		t.Fatalf("сама функция в базе работает? %v %s", e2, raw)
	}
}

// Полный путь фронта: JWT -> маршрутизатор -> allowlist -> база -> RLS.
func TestHTTPStackAgainstRealDatabase(t *testing.T) {
	db := newDB(t, 4)
	handler := httpapi.New(service.NewRPC(db, 10*time.Second, quietLog()), auth.NewVerifier(jwtSecret, "authenticated,anon"), quietLog()).Handler()
	srv := httptest.NewServer(handler)
	defer srv.Close()

	token := func(sub string) string {
		raw, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
			"sub": sub, "role": "authenticated", "aud": "authenticated", "exp": time.Now().Add(time.Hour).Unix(),
		}).SignedString([]byte(jwtSecret))
		if err != nil {
			t.Fatalf("подпись токена: %v", err)
		}
		return raw
	}

	post := func(sub, body string) (int, string) {
		req, err := http.NewRequest(http.MethodPost, srv.URL+"/rest/v1/rpc/get_server_members", strings.NewReader(body))
		if err != nil {
			t.Fatalf("запрос: %v", err)
		}
		req.Header.Set("Authorization", "Bearer "+token(sub))
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("отправка: %v", err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(raw)
	}

	status, body := post("sub-a", `{"p_server_id":"aes"}`)
	if status != http.StatusOK {
		t.Fatalf("свой клан: статус %d, тело %s", status, body)
	}
	if !strings.Contains(body, "Warrior") || !strings.Contains(body, "Healer") {
		t.Errorf("свой клан вернул %s", body)
	}

	status, body = post("sub-a", `{"p_server_id":"other"}`)
	if status != http.StatusOK {
		t.Fatalf("чужой клан: статус %d, тело %s", status, body)
	}
	if body != "[]" {
		t.Errorf("чужой клан вернул %s, хотим пустой массив — это утечка изоляции кланов", body)
	}

	status, body = post("sub-a", `{"p_wrong_name":1}`)
	if status != http.StatusBadRequest {
		t.Errorf("лишний параметр дал статус %d, тело %s", status, body)
	}
	if !strings.Contains(body, "PGRST") {
		t.Errorf("ответ не в форме PostgREST: %s", body)
	}
}
