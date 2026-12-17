package route

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"slices"
	"time"

	"github.com/projectdiscovery/subfinder/v2/pkg/runner"
)

const MaxDuration = 60

const (
	sourceTimeoutSeconds = 8
	discoveryDeadline    = 35 * time.Second
)

type discovery struct {
	Host    string   `json:"host"`
	Sources []string `json:"sources"`
}

func GET(w http.ResponseWriter, r *http.Request) {
	// Go reads the process environment, so env.ts and its dev default do not
	// apply: without a secret set, every request is refused.
	secret := os.Getenv("INTERNAL_API_SECRET")
	if secret == "" || r.Header.Get("Authorization") != secret {
		writeError(w, http.StatusUnauthorized, "Unauthorized")
		return
	}

	domain := r.URL.Query().Get("domain")
	if domain == "" {
		writeError(w, http.StatusBadRequest, `"domain" param is required`)
		return
	}

	subfinder, err := runner.NewRunner(&runner.Options{
		Timeout:            sourceTimeoutSeconds,
		MaxEnumerationTime: 1,
		Silent:             true,
		DisableUpdateCheck: true,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), discoveryDeadline)
	defer cancel()

	// At the deadline subfinder returns the hosts found so far.
	found, err := subfinder.EnumerateSingleDomainWithCtx(ctx, domain, []io.Writer{io.Discard})
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}

	discoveries := make([]discovery, 0, len(found))
	for host, sources := range found {
		names := make([]string, 0, len(sources))
		for source := range sources {
			names = append(names, source)
		}
		slices.Sort(names)

		discoveries = append(discoveries, discovery{Host: host, Sources: names})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"discoveries": discoveries,
		"incomplete":  ctx.Err() != nil,
	})
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{"error": true, "message": message})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(body)
}
