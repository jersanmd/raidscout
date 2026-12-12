package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/e1vens/raidscout/backend/internal/auth"
	"github.com/e1vens/raidscout/backend/internal/config"
	"github.com/e1vens/raidscout/backend/internal/repository"
	"github.com/e1vens/raidscout/backend/internal/service"
	"github.com/e1vens/raidscout/backend/internal/transport/httpapi"
)

func main() {
	if err := run(); err != nil {
		slog.Error("остановка из-за ошибки", "err", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	log := newLogger(cfg.LogLevel)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	db, err := repository.New(ctx, cfg.DatabaseURL, cfg.DBMaxConns)
	if err != nil {
		return err
	}
	defer db.Close()

	rpc := service.NewRPC(db, cfg.RPCTimeout, log)
	handler := httpapi.New(rpc, auth.NewVerifier(cfg.JWTSecret, cfg.JWTAudience), log).Handler()

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      90 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()
	log.Info("api готов", "addr", cfg.Addr, "env", cfg.Env)

	select {
	case <-ctx.Done():
		log.Info("сигнал остановки, доливаю запросы")
	case err := <-errCh:
		return err
	}

	// Отдельный контекст: сигнал уже снял основной, а graceful shutdown должен иметь свой бюджет.
	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		return errors.Join(errors.New("сервер не остановился корректно"), err)
	}
	return nil
}

func newLogger(level string) *slog.Logger {
	var lv slog.Level
	switch strings.ToLower(level) {
	case "debug":
		lv = slog.LevelDebug
	case "warn":
		lv = slog.LevelWarn
	case "error":
		lv = slog.LevelError
	default:
		lv = slog.LevelInfo
	}
	h := slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: lv})
	return slog.New(h)
}
