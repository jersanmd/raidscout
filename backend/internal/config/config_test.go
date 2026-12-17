package config

import (
	"os"
	"testing"
	"time"
)

func TestLoad(t *testing.T) {
	// t.Setenv несовместим с t.Parallel: общий процесс-окружение на все тесты.
	tests := []struct {
		name    string
		env     map[string]string
		wantErr bool
		check   func(Config) bool
	}{
		{
			name:    "нет обязательных переменных",
			env:     nil,
			wantErr: true,
		},
		{
			name:    "только база",
			env:     map[string]string{"DATABASE_URL": "postgres://x"},
			wantErr: true,
		},
		{
			name: "полный набор",
			env: map[string]string{
				"DATABASE_URL":        "postgres://x",
				"SUPABASE_JWT_SECRET": "secret",
				"ADDR":                ":9090",
				"DB_MAX_CONNS":        "7",
				"RPC_TIMEOUT":         "3s",
				"SHUTDOWN_TIMEOUT":    "1m",
			},
			check: func(c Config) bool {
				return c.Addr == ":9090" && c.DBMaxConns == 7 && c.RPCTimeout == 3*time.Second && c.ShutdownTimeout == time.Minute
			},
		},
		{
			name: "DB_MAX_CONNS не число",
			env: map[string]string{
				"DATABASE_URL":        "postgres://x",
				"SUPABASE_JWT_SECRET": "secret",
				"DB_MAX_CONNS":        "много",
			},
			wantErr: true,
		},
		{
			name: "RPC_TIMEOUT ноль",
			env: map[string]string{
				"DATABASE_URL":        "postgres://x",
				"SUPABASE_JWT_SECRET": "secret",
				"RPC_TIMEOUT":         "0s",
			},
			wantErr: true,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			for k, v := range tt.env {
				t.Setenv(k, v)
			}
			for _, k := range []string{"ADDR", "DATABASE_URL", "SUPABASE_JWT_SECRET", "DB_MAX_CONNS", "RPC_TIMEOUT", "SHUTDOWN_TIMEOUT", "LOG_LEVEL", "ENV", "SUPABASE_JWT_AUDIENCE"} {
				if _, ok := tt.env[k]; !ok {
					os.Unsetenv(k)
				}
			}

			cfg, err := Load()
			if tt.wantErr {
				if err == nil {
					t.Fatalf("ожидалась ошибка, получили %+v", cfg)
				}
				return
			}
			if err != nil {
				t.Fatalf("неожиданная ошибка: %v", err)
			}
			if tt.check != nil && !tt.check(cfg) {
				t.Fatalf("конфиг не прошёл проверку: %+v", cfg)
			}
		})
	}
}
