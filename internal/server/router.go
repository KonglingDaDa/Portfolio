// Package server is the composition root for the HTTP API and embedded frontend.
package server

import (
	"database/sql"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"path"
	"strings"

	"portfolio/internal/ai"
	"portfolio/internal/analytics"
	"portfolio/internal/attachments"
	c "portfolio/internal/contracts"
	"portfolio/internal/exporter"
	"portfolio/internal/intraday"
	"portfolio/internal/journal"
	"portfolio/internal/settings"
	"portfolio/internal/stocks"
	"portfolio/internal/webdist"
)

func NewRouter(database *sql.DB, stateDir string) http.Handler {
	api := http.NewServeMux()
	api.HandleFunc("GET "+c.APIPrefix+"/health", func(w http.ResponseWriter, r *http.Request) {
		if err := database.PingContext(r.Context()); err != nil {
			c.InternalError(w, r, err)
			return
		}
		c.WriteJSON(w, http.StatusOK, c.Health{Status: "ok", APIVersion: 1})
	})
	for _, register := range []func(*http.ServeMux, *sql.DB, string){
		settings.RegisterRoutes, attachments.RegisterRoutes, ai.RegisterRoutes, intraday.RegisterRoutes,
		analytics.RegisterRoutes, journal.RegisterRoutes, exporter.RegisterRoutes, stocks.RegisterRoutes,
	} {
		register(api, database, stateDir)
	}
	mux := http.NewServeMux()
	mux.Handle("/api", apiHandler(api))
	mux.Handle("/api/", apiHandler(api))
	mux.Handle("/", staticHandler(webdist.Files()))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "DENY")
		// Local-only binding still needs a Host check. The 127.0.0.3 mapping
		// forwards to the same loopback listener without changing the browser Host.
		if !localHost(r.Host) {
			c.WriteError(w, http.StatusForbidden, c.CodeForbidden, "Expected a local host")
			return
		}
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		if crossOriginChange(r) {
			c.WriteError(w, http.StatusForbidden, c.CodeForbidden, "Cross-origin changes are not allowed")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func crossOriginChange(r *http.Request) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	}
	switch r.Header.Get("Sec-Fetch-Site") {
	case "", "same-origin", "none":
	default:
		return true
	}
	// This HTTP-only service also accepts an absent Origin for local CLI clients.
	if origin := r.Header.Get("Origin"); origin != "" {
		return !strings.EqualFold(origin, "http://"+r.Host)
	}
	return false
}

func localHost(host string) bool {
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	return host == "127.0.0.1" || host == "127.0.0.3" || strings.EqualFold(host, "localhost")
}

func apiHandler(mux *http.ServeMux) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// Handler returns a nonempty pattern for registered routes and mux redirects.
		// For unsupported methods, probe the known methods used by the v1 contract.
		_, pattern := mux.Handler(r)
		if pattern != "" {
			mux.ServeHTTP(w, r)
			return
		}
		var allow []string
		for _, method := range []string{"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"} {
			probe := *r
			probe.Method = method
			if _, match := mux.Handler(&probe); match != "" {
				allow = append(allow, method)
			}
		}
		if len(allow) > 0 {
			w.Header().Set("Allow", strings.Join(allow, ", "))
			c.WriteError(w, http.StatusMethodNotAllowed, c.CodeMethodNotAllowed, "Method not allowed")
			return
		}
		c.WriteError(w, http.StatusNotFound, c.CodeNotFound, "API route not found")
	}
}

func staticHandler(files fs.FS) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}
		if !fs.ValidPath(name) || name == "." || strings.HasPrefix(path.Base(name), ".") {
			http.NotFound(w, r)
			return
		}
		stat, err := fs.Stat(files, name)
		if err != nil || stat.IsDir() {
			if name == "index.html" {
				w.Header().Set("Content-Type", "text/plain; charset=utf-8")
				w.WriteHeader(http.StatusServiceUnavailable)
				if r.Method != http.MethodHead {
					if _, err := w.Write([]byte("Frontend not built. Run make build or start Vite.\n")); err != nil {
						slog.Warn("write static response", "error", err)
					}
				}
				return
			}
			http.NotFound(w, r)
			return
		}
		if strings.HasPrefix(name, "assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		http.ServeFileFS(w, r, files, name)
	}
}
