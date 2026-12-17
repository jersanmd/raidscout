package auth

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/golang-jwt/jwt/v5"
)

var ErrInvalidToken = errors.New("токен не пройёл проверку")

type Token struct {
	Subject string
	Role    string
	Claims  jwt.MapClaims
}

type Verifier struct {
	secret   []byte
	audience map[string]bool
}

func NewVerifier(secret, audienceList string) *Verifier {
	aud := map[string]bool{}
	for _, a := range strings.Split(audienceList, ",") {
		if a = strings.TrimSpace(a); a != "" {
			aud[a] = true
		}
	}
	return &Verifier{secret: []byte(secret), audience: aud}
}

func (v *Verifier) Verify(raw string) (*Token, error) {
	claims := jwt.MapClaims{}
	// HS256 фиксируем здесь, иначе парсер берёт алгоритм из самого токена.
	parser := jwt.NewParser(jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired())
	if _, err := parser.ParseWithClaims(raw, claims, func(*jwt.Token) (any, error) {
		return v.secret, nil
	}); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidToken, err)
	}

	if len(v.audience) > 0 {
		aud, err := claims.GetAudience()
		if err != nil || !containsAny(aud, v.audience) {
			return nil, fmt.Errorf("%w: незнакомый audience", ErrInvalidToken)
		}
	}

	tok := &Token{Claims: claims}
	if s, ok := claims["sub"].(string); ok {
		tok.Subject = s
	}
	if r, ok := claims["role"].(string); ok {
		tok.Role = r
	}
	if tok.Role == "" {
		return nil, fmt.Errorf("%w: в токене нет role", ErrInvalidToken)
	}
	return tok, nil
}

// JSON — тело для request.jwt.claims: RLS читает ровно то, что читал бы PostgREST.
func (t *Token) JSON() ([]byte, error) { return json.Marshal(map[string]any(t.Claims)) }

func containsAny(values []string, set map[string]bool) bool {
	for _, v := range values {
		if set[v] {
			return true
		}
	}
	return false
}
