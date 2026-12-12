package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"

	"github.com/e1vens/raidscout/backend/internal/auth"
	"github.com/e1vens/raidscout/backend/internal/service"
)

const defaultMaxBody = 1 << 20

type Invoker interface {
	Invoke(ctx context.Context, tok *auth.Token, fn string, args map[string]json.RawMessage) (json.RawMessage, error)
	Health(ctx context.Context) error
}

type Server struct {
	invoker Invoker
	verify  *auth.Verifier
	log     *slog.Logger
	maxBody int64
}

func New(invoker Invoker, verify *auth.Verifier, log *slog.Logger) *Server {
	if log == nil {
		log = slog.Default()
	}
	return &Server{invoker: invoker, verify: verify, log: log, maxBody: defaultMaxBody}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.healthz)
	// /rest/v1/rpc/{fn} — путь PostgREST: Caddy отдаёт его на Go, остальной /rest/v1 остаётся
	// у PostgREST, и фронт продолжает работать без правок.
	mux.HandleFunc("POST /rest/v1/rpc/{fn}", s.authorize(s.rpc))
	mux.HandleFunc("POST /rpc/{fn}", s.authorize(s.rpc))
	mux.HandleFunc("/", s.notFound)
	return s.recover(s.requestID(s.access(mux)))
}

func (s *Server) healthz(w http.ResponseWriter, r *http.Request) {
	if err := s.invoker.Health(r.Context()); err != nil {
		s.log.Warn("healthz: база недоступна", "err", err)
		writeError(w, &service.Error{Status: http.StatusServiceUnavailable, Code: "PGRST503", Message: "база недоступна"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) notFound(w http.ResponseWriter, r *http.Request) {
	writeError(w, &service.Error{Status: http.StatusNotFound, Code: "PGRST404", Message: "нет такого пути"})
}

func (s *Server) rpc(w http.ResponseWriter, r *http.Request) {
	fn := r.PathValue("fn")
	if fn == "" {
		writeError(w, &service.Error{Status: http.StatusBadRequest, Code: "PGRST100", Message: "не указано имя функции"})
		return
	}

	args, err := decodeArgs(r.Body, s.maxBody)
	if err != nil {
		writeError(w, &service.Error{Status: http.StatusBadRequest, Code: "PGRST102", Message: err.Error()})
		return
	}

	tok, ok := tokenFrom(r.Context())
	if !ok {
		writeError(w, &service.Error{Status: http.StatusUnauthorized, Code: "PGRST301", Message: "нет проверенного токена"})
		return
	}

	out, err := s.invoker.Invoke(r.Context(), tok, fn, args)
	if err != nil {
		if se, ok := err.(*service.Error); ok {
			writeError(w, se)
			return
		}
		s.log.Error("rpc: неожиданная ошибка", "fn", fn, "err", err)
		writeError(w, &service.Error{Status: http.StatusInternalServerError, Code: "PGRST500", Message: "внутренняя ошибка сервера"})
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(out)
}

func decodeArgs(body io.ReadCloser, limit int64) (map[string]json.RawMessage, error) {
	if limit > 0 {
		body = http.MaxBytesReader(nil, body, limit)
	}
	raw, err := io.ReadAll(body)
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 || string(raw) == "null" {
		return map[string]json.RawMessage{}, nil
	}
	args := map[string]json.RawMessage{}
	if err := json.Unmarshal(raw, &args); err != nil {
		return nil, errors.New("тело должно быть JSON-объектом с параметрами функции")
	}
	return args, nil
}
