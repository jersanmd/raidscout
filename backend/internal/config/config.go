package config

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Addr            string
	Env             string
	LogLevel        string
	DatabaseURL     string
	JWTSecret       string
	JWTAudience     string
	DBMaxConns      int32
	ShutdownTimeout time.Duration
	RPCTimeout      time.Duration
}

func Load() (Config, error) {
	cfg := Config{
		Addr:            getenv("ADDR", ":8080"),
		Env:             getenv("ENV", "development"),
		LogLevel:        strings.ToLower(getenv("LOG_LEVEL", "info")),
		DatabaseURL:     os.Getenv("DATABASE_URL"),
		JWTSecret:       os.Getenv("SUPABASE_JWT_SECRET"),
		JWTAudience:     getenv("SUPABASE_JWT_AUDIENCE", "authenticated"),
		DBMaxConns:      10,
		ShutdownTimeout: 15 * time.Second,
		RPCTimeout:      10 * time.Second,
	}

	var errs []error
	if cfg.DatabaseURL == "" {
		errs = append(errs, errors.New("DATABASE_URL обязателен"))
	}
	if cfg.JWTSecret == "" {
		errs = append(errs, errors.New("SUPABASE_JWT_SECRET обязателен"))
	}
	if v, err := getenvInt("DB_MAX_CONNS", 0); err != nil {
		errs = append(errs, fmt.Errorf("DB_MAX_CONNS: %w", err))
	} else if v > 0 {
		cfg.DBMaxConns = int32(v)
	}
	if v, err := getenvDuration("SHUTDOWN_TIMEOUT", 0); err != nil {
		errs = append(errs, fmt.Errorf("SHUTDOWN_TIMEOUT: %w", err))
	} else if v > 0 {
		cfg.ShutdownTimeout = v
	}
	if v, err := getenvDuration("RPC_TIMEOUT", 0); err != nil {
		errs = append(errs, fmt.Errorf("RPC_TIMEOUT: %w", err))
	} else if v > 0 {
		cfg.RPCTimeout = v
	}
	return cfg, errors.Join(errs...)
}

func getenv(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func getenvInt(key string, def int) (int, error) {
	raw := os.Getenv(key)
	if raw == "" {
		return def, nil
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("нужно целое число, получено %q", raw)
	}
	if v <= 0 {
		return 0, fmt.Errorf("нужно число больше нуля, получено %d", v)
	}
	return v, nil
}

func getenvDuration(key string, def time.Duration) (time.Duration, error) {
	raw := os.Getenv(key)
	if raw == "" {
		return def, nil
	}
	v, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("нужен формат вида 5s, получено %q", raw)
	}
	if v <= 0 {
		return 0, fmt.Errorf("нужно значение больше нуля, получено %s", v)
	}
	return v, nil
}
