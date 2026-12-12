package auth

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const secret = "test-secret"

func sign(t *testing.T, claims jwt.MapClaims) string {
	t.Helper()
	raw, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(secret))
	if err != nil {
		t.Fatalf("подпись токена: %v", err)
	}
	return raw
}

func TestVerify(t *testing.T) {
	t.Parallel()
	now := time.Now()
	v := NewVerifier(secret, "authenticated,anon")

	tests := []struct {
		name    string
		token   string
		wantErr bool
		role    string
		sub     string
	}{
		{
			name:  "обычный пользователь",
			token: sign(t, jwt.MapClaims{"sub": "u-1", "role": "authenticated", "aud": "authenticated", "exp": now.Add(time.Hour).Unix()}),
			role:  "authenticated", sub: "u-1",
		},
		{
			name:  "аноним",
			token: sign(t, jwt.MapClaims{"role": "anon", "aud": "anon", "exp": now.Add(time.Hour).Unix()}),
			role:  "anon",
		},
		{
			name:    "просрочен",
			token:   sign(t, jwt.MapClaims{"role": "authenticated", "aud": "authenticated", "exp": now.Add(-time.Minute).Unix()}),
			wantErr: true,
		},
		{
			name:    "без exp",
			token:   sign(t, jwt.MapClaims{"role": "authenticated", "aud": "authenticated"}),
			wantErr: true,
		},
		{
			name:    "чужой audience",
			token:   sign(t, jwt.MapClaims{"role": "authenticated", "aud": "service_role", "exp": now.Add(time.Hour).Unix()}),
			wantErr: true,
		},
		{
			name:    "поддельная роль без role",
			token:   sign(t, jwt.MapClaims{"aud": "authenticated", "exp": now.Add(time.Hour).Unix()}),
			wantErr: true,
		},
		{name: "мусор вместо токена", token: "abc", wantErr: true},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			tok, err := v.Verify(tt.token)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("ожидалась ошибка, получили %+v", tok)
				}
				return
			}
			if err != nil {
				t.Fatalf("неожиданная ошибка: %v", err)
			}
			if tok.Role != tt.role {
				t.Errorf("role = %s, хотим %s", tok.Role, tt.role)
			}
			if tt.sub != "" && tok.Subject != tt.sub {
				t.Errorf("sub = %s, хотим %s", tok.Subject, tt.sub)
			}
		})
	}
}

func TestVerifyRejectsWrongSecretAndNone(t *testing.T) {
	t.Parallel()
	v := NewVerifier(secret, "authenticated")

	forged, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"role": "service_role", "aud": "authenticated", "exp": time.Now().Add(time.Hour).Unix(),
	}).SignedString([]byte("не тот секрет"))
	if err != nil {
		t.Fatalf("подпись: %v", err)
	}
	if _, err := v.Verify(forged); err == nil {
		t.Fatal("токен с чужим секретом принят")
	}

	none := jwt.NewWithClaims(jwt.SigningMethodNone, jwt.MapClaims{"role": "service_role"})
	raw, err := none.SignedString(jwt.UnsafeAllowNoneSignatureType)
	if err != nil {
		t.Fatalf("подпись none: %v", err)
	}
	if _, err := v.Verify(raw); err == nil {
		t.Fatal("принят токен с алгоритмом none")
	}
}

func TestTokenJSON(t *testing.T) {
	t.Parallel()
	v := NewVerifier(secret, "authenticated")
	tok, err := v.Verify(sign(t, jwt.MapClaims{"role": "authenticated", "aud": "authenticated", "sub": "u-9", "exp": time.Now().Add(time.Hour).Unix()}))
	if err != nil {
		t.Fatalf("проверка: %v", err)
	}
	raw, err := tok.JSON()
	if err != nil {
		t.Fatalf("упаковка claim'ов: %v", err)
	}
	if want := `"sub":"u-9"`; !contains(string(raw), want) {
		t.Fatalf("в request.jwt.claims нет %s: %s", want, raw)
	}
}

func contains(haystack, needle string) bool {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if haystack[i:i+len(needle)] == needle {
			return true
		}
	}
	return false
}
