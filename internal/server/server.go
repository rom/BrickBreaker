// Package server implements the BrickBreaker HTTP handlers: the JSON API,
// the static front-end and the security headers around them.
package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/rom/brickbreaker/internal/clientip"
	"github.com/rom/brickbreaker/internal/config"
	"github.com/rom/brickbreaker/internal/highscores"
	"github.com/rom/brickbreaker/internal/ratelimit"
	"github.com/rom/brickbreaker/internal/static"
)

// Request size limits.
const (
	// MaxScoreBody is the largest accepted POST /api/highscores body.
	MaxScoreBody = 4 << 10
	// MaxBody limits every other request body (none is expected).
	MaxBody = 16 << 10
	// MaxHeaderBytes is passed to http.Server.
	MaxHeaderBytes = 16 << 10
)

// Options configures a Server.
type Options struct {
	Config  *config.Config
	Version string
	// Files is the front-end build. Immutable marks an embedded build that
	// never changes while running (enables unconditional caching).
	Files     fs.FS
	Immutable bool
	Store     *highscores.Store
	Log       *slog.Logger
}

// Server holds the handlers and their state.
type Server struct {
	cfg     *config.Config
	version string
	store   *highscores.Store
	limiter *ratelimit.Limiter
	ip      clientip.Resolver
	log     *slog.Logger
	files   http.Handler
	csp     string
	xfo     string
	hsts    string
}

// New creates a server.
func New(o Options) (*Server, error) {
	if o.Config == nil || o.Store == nil || o.Files == nil {
		return nil, errors.New("server: Config, Store and Files are required")
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	prefixes, err := o.Config.TrustedPrefixes()
	if err != nil {
		return nil, err
	}
	s := &Server{
		cfg:     o.Config,
		version: o.Version,
		store:   o.Store,
		limiter: ratelimit.New(o.Config.Scores.RatePerMinute, o.Config.Scores.RateBurst),
		ip:      clientip.Resolver{Trust: o.Config.Proxy.Trust, Trusted: prefixes},
		log:     o.Log,
		csp:     CSP(o.Config.HTTP.FrameAncestors),
	}
	switch strings.Join(o.Config.HTTP.FrameAncestors, " ") {
	case "'self'":
		s.xfo = "SAMEORIGIN"
	case "'none'":
		s.xfo = "DENY"
	}
	if o.Config.TLS.HSTSMaxAge > 0 {
		s.hsts = "max-age=" + strconv.Itoa(o.Config.TLS.HSTSMaxAge)
	}
	sh := static.New(o.Files, o.Immutable, o.Config.HTTP.Compress)
	if sh.HasIndex() {
		s.files = sh
	} else {
		o.Log.Warn("front-end build not found (index.html missing): serving a placeholder page; run `make build` or pass -static DIR")
		s.files = http.HandlerFunc(notBuilt)
	}
	return s, nil
}

// CSP returns the Content-Security-Policy for the given frame-ancestors.
func CSP(frameAncestors []string) string {
	return strings.Join([]string{
		"default-src 'self'",
		"script-src 'self'",
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob:",
		"font-src 'self' data:",
		"media-src 'self' blob: data:",
		"connect-src 'self'",
		"worker-src 'self' blob:",
		"manifest-src 'self'",
		"frame-ancestors " + strings.Join(frameAncestors, " "),
		"form-action 'self'",
		"object-src 'none'",
		"base-uri 'self'",
	}, "; ")
}

// PermissionsPolicy allows the gamepad, fullscreen and autoplay for the
// game's own origin and disables powerful features it never uses.
const PermissionsPolicy = "gamepad=(self), fullscreen=(self), autoplay=(self), " +
	"accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), " +
	"magnetometer=(), microphone=(), midi=(), payment=(), publickey-credentials-get=(), " +
	"screen-wake-lock=(self), serial=(), usb=(), xr-spatial-tracking=()"

// Handler returns the complete handler for the game listener.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.health)
	mux.HandleFunc("GET /api/config", s.clientConfig)
	mux.HandleFunc("GET /api/highscores", s.listScores)
	mux.HandleFunc("POST /api/highscores", s.submitScore)
	for path, allow := range map[string]string{
		"/api/health": "GET, HEAD", "/api/config": "GET, HEAD", "/api/highscores": "GET, HEAD, POST",
	} {
		mux.HandleFunc(path, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Allow", allow)
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		})
	}
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	mux.Handle("/", s.files)
	return s.recoverer(s.securityHeaders(s.logRequests(limitBody(mux))))
}

func (s *Server) securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", s.csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Permissions-Policy", PermissionsPolicy)
		// The arcade launcher removes COOP (meaningless inside its frame)
		// and rewrites frame-ancestors / drops X-Frame-Options.
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		if s.xfo != "" {
			h.Set("X-Frame-Options", s.xfo)
		}
		if r.TLS != nil && s.hsts != "" {
			h.Set("Strict-Transport-Security", s.hsts)
		}
		next.ServeHTTP(w, r)
	})
}

func limitBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ContentLength > MaxBody {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, MaxBody)
		next.ServeHTTP(w, r)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
	bytes  int64
}

func (w *statusWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	n, err := w.ResponseWriter.Write(b)
	w.bytes += int64(n)
	return n, err
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w}
		next.ServeHTTP(sw, r)
		level := slog.LevelDebug
		if strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/health" || sw.status >= 500 {
			level = slog.LevelInfo
		}
		s.log.Log(r.Context(), level, "request", "method", r.Method, "path", r.URL.Path,
			"status", sw.status, "bytes", sw.bytes, "client", s.ip.IP(r),
			"duration", time.Since(start).Round(time.Microsecond))
	})
}

func (s *Server) recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				if v == http.ErrAbortHandler {
					panic(v)
				}
				s.log.Error("panic in handler", "path", r.URL.Path, "panic", fmt.Sprint(v))
				writeError(w, http.StatusInternalServerError, "internal error")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// --- API -----------------------------------------------------------------

func writeJSON(w http.ResponseWriter, status int, v any) {
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "version": s.version})
}

// ClientConfig is the body of GET /api/config.
type ClientConfig struct {
	DefaultLanguage   string `json:"defaultLanguage"`
	DefaultDifficulty string `json:"defaultDifficulty"`
	DefaultVariant    string `json:"defaultVariant"`
	DefaultView       string `json:"defaultView"`
	DemoIdleSeconds   int    `json:"demoIdleSeconds"`
	LauncherURL       string `json:"launcherUrl"`
	Version           string `json:"version"`
	UnlockAllLevels   bool   `json:"unlockAllLevels"`
	MaxScores         int    `json:"maxScores"`
}

func (s *Server) clientConfig(w http.ResponseWriter, _ *http.Request) {
	g := s.cfg.Game
	writeJSON(w, http.StatusOK, ClientConfig{
		DefaultLanguage: g.DefaultLanguage, DefaultDifficulty: g.DefaultDifficulty,
		DefaultVariant: g.DefaultVariant, DefaultView: g.DefaultView,
		DemoIdleSeconds: g.DemoIdleSeconds, LauncherURL: g.LauncherURL,
		Version: s.version, UnlockAllLevels: g.UnlockAllLevels, MaxScores: s.cfg.Scores.Max,
	})
}

type listResponse struct {
	Entries []highscores.Entry `json:"entries"`
}

func (s *Server) listScores(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	entries, err := s.store.Top(q.Get("variant"), q.Get("difficulty"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, listResponse{Entries: entries})
}

func (s *Server) submitScore(w http.ResponseWriter, r *http.Request) {
	if !s.sameOrigin(r) {
		writeError(w, http.StatusForbidden, "cross-origin request rejected")
		return
	}
	if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
		return
	}
	client := s.ip.IP(r)
	if !s.limiter.Allow(client) {
		secs := int(s.limiter.RetryAfter(client).Seconds()) + 1
		w.Header().Set("Retry-After", strconv.Itoa(secs))
		writeError(w, http.StatusTooManyRequests, "too many submissions, try again later")
		return
	}
	if r.ContentLength > MaxScoreBody {
		writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, MaxScoreBody)
	var sub highscores.Submission
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&sub); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	if dec.More() {
		writeError(w, http.StatusBadRequest, "invalid JSON body: trailing data")
		return
	}
	res, err := s.store.Submit(sub)
	var verr *highscores.ValidationError
	switch {
	case errors.As(err, &verr):
		s.log.Info("score rejected", "client", client, "reason", verr.Msg)
		writeError(w, http.StatusBadRequest, verr.Msg)
		return
	case err != nil:
		// The entry is in memory and is written with the next change.
		s.log.Error("saving high scores failed", "err", err)
	}
	if res.Accepted {
		s.log.Info("new high score", "client", client, "name", res.Entries[res.Rank-1].Name,
			"score", sub.Score, "variant", sub.Variant, "difficulty", sub.Difficulty, "rank", res.Rank)
	}
	writeJSON(w, http.StatusOK, res)
}

// sameOrigin rejects browser requests made by other sites. Browsers send
// Sec-Fetch-Site (modern) and Origin (all CORS and POST requests); clients
// that send neither are not browsers and could forge anything anyway.
func (s *Server) sameOrigin(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Site") {
	case "", "same-origin", "none":
	default:
		return false
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return false
	}
	hosts := []string{r.Host}
	if s.ip.FromTrustedProxy(r) {
		if fh := r.Header.Get("X-Forwarded-Host"); fh != "" {
			hosts = append(hosts, strings.TrimSpace(strings.Split(fh, ",")[0]))
		}
	}
	for _, h := range hosts {
		if sameHost(u.Host, h) {
			return true
		}
	}
	return false
}

// sameHost compares an Origin host[:port] with a Host header. A Host without
// port (e.g. rewritten by a proxy using nginx's $host) matches on the name.
func sameHost(originHost, host string) bool {
	originHost, host = strings.ToLower(originHost), strings.ToLower(host)
	if originHost == host {
		return true
	}
	if _, _, err := net.SplitHostPort(host); err == nil {
		return false
	}
	oh, _, err := net.SplitHostPort(originHost)
	if err != nil {
		return false
	}
	return strings.Trim(oh, "[]") == strings.Trim(host, "[]")
}

func notBuilt(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" && r.URL.Path != "/index.html" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusServiceUnavailable)
	_, _ = fmt.Fprint(w, `<!doctype html><html lang="en"><meta charset="utf-8"><title>BrickBreaker</title>
<body style="font-family:sans-serif;max-width:40em;margin:3em auto">
<h1>BrickBreaker</h1><p>The server is running, but the front-end was not built into this binary.
Run <code>make build</code> (or <code>cd web &amp;&amp; npm run build</code> and start the server with <code>-static web/dist</code>).</p></body></html>
`)
}

// --- HTTP → HTTPS redirect listener --------------------------------------

var (
	acmeTokenRE = regexp.MustCompile(`^[A-Za-z0-9_-]{1,256}$`)
	hostRE      = regexp.MustCompile(`^[A-Za-z0-9.-]{1,253}$|^\[[0-9A-Fa-f:.]+\]$`)
)

// RedirectHandler redirects plain HTTP to HTTPS on httpsPort and, when
// acmeWebroot is set, serves ACME http-01 challenge files from
// acmeWebroot/.well-known/acme-challenge/.
func (s *Server) RedirectHandler(httpsPort int, acmeWebroot string) http.Handler {
	return s.recoverer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		const acme = "/.well-known/acme-challenge/"
		if acmeWebroot != "" && strings.HasPrefix(r.URL.Path, acme) {
			token := strings.TrimPrefix(r.URL.Path, acme)
			if !acmeTokenRE.MatchString(token) {
				http.NotFound(w, r)
				return
			}
			data, err := os.ReadFile(filepath.Join(acmeWebroot, ".well-known", "acme-challenge", token))
			if err != nil {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			_, _ = w.Write(data)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "use HTTPS", http.StatusBadRequest)
			return
		}
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
			if strings.Contains(h, ":") {
				host = "[" + h + "]"
			}
		}
		if !hostRE.MatchString(host) {
			http.Error(w, "bad host", http.StatusBadRequest)
			return
		}
		target := "https://" + host
		if httpsPort != 443 {
			target += ":" + strconv.Itoa(httpsPort)
		}
		target += r.URL.RequestURI()
		http.Redirect(w, r, target, http.StatusPermanentRedirect)
	}))
}
