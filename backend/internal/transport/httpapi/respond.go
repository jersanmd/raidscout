package httpapi

import (
	"encoding/json"
	"net/http"

	"github.com/e1vens/raidscout/backend/internal/service"
)

type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Details string `json:"details"`
	Hint    string `json:"hint"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "cannot encode response", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

func writeError(w http.ResponseWriter, e *service.Error) {
	writeJSON(w, e.Status, errorBody{Code: e.Code, Message: e.Message, Details: e.Details, Hint: e.Hint})
}
