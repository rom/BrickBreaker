package server

import (
	"bytes"
	"compress/gzip"
	"crypto/tls"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/rom/brickbreaker/internal/config"
	"github.com/rom/brickbreaker/internal/highscores"
)

var testFiles = fstest.MapFS{
	"index.html":               {Data: []byte("<!doctype html><title>BrickBreaker</title>")},
	"assets/index-abc123.js":   {Data: []byte(strings.Repeat("console.log('brick');\n", 200))},
	"assets/sprite-d4e5f6.png": {Data: []byte("\x89PNG\r\n\x1a\nfake")},
	"favicon.svg":              {Data: []byte("<svg xmlns='http://www.w3.org/2000/svg'/>")},
	".secret":                  {Data: []byte("nope")},
}

func newTestServer(t *testing.T, mut func(*config.Config)) (*Server, http.Handler) {
	t.Helper()
	cfg := config.Defaults()
	cfg.DataDir = ""
	if mut != nil {
		mut(&cfg)
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	store, err := highscores.Open(t.TempDir(), cfg.Scores.Max)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(Options{Config: &cfg, Version: "v-test", Files: testFiles, Immutable: true, Store: store,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	return s, s.Handler()
}

func do(h http.Handler, method, target string, body string, hdr map[string]string) *httptest.ResponseRecorder {
	var r io.Reader
	if body != "" {
		r = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, target, r)
	req.RemoteAddr = "192.0.2.10:5555"
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

var jsonHdr = map[string]string{"Content-Type": "application/json"}

const goodScore = `{"name":"Åsa","score":4200,"level":3,"variant":"arkanoid","difficulty":"normal","hero":"hedda","durationMs":120000,"bricks":90}`

func TestHealthAndConfig(t *testing.T) {
	_, h := newTestServer(t, func(c *config.Config) {
		c.Game.DefaultLanguage = "sv"
		c.Game.DefaultView = "3d"
		c.Game.LauncherURL = "https://arcade.example.com/"
		c.Game.UnlockAllLevels = true
		c.Game.DemoIdleSeconds = 45
	})
	w := do(h, "GET", "/api/health", "", nil)
	if w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"status":"ok","version":"v-test"}` {
		t.Fatalf("health: %d %s", w.Code, w.Body)
	}
	if w.Header().Get("Cache-Control") != "no-store" || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
		t.Fatal("API headers missing")
	}
	w = do(h, "GET", "/api/config", "", nil)
	var got map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{
		"defaultLanguage": "sv", "defaultDifficulty": "normal", "defaultVariant": "arkanoid", "defaultView": "3d",
		"demoIdleSeconds": 45.0, "launcherUrl": "https://arcade.example.com/", "version": "v-test",
		"unlockAllLevels": true, "maxScores": 10.0,
	}
	if len(got) != len(want) {
		t.Fatalf("config keys: %v", got)
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("config %s = %v, want %v", k, got[k], v)
		}
	}
	if w := do(h, "HEAD", "/api/health", "", nil); w.Code != 200 {
		t.Fatalf("HEAD health: %d", w.Code)
	}
}

func TestSecurityHeaders(t *testing.T) {
	_, h := newTestServer(t, nil)
	for _, path := range []string{"/", "/api/health", "/missing", "/api/nope"} {
		w := do(h, "GET", path, "", nil)
		hd := w.Header()
		csp := hd.Get("Content-Security-Policy")
		for _, d := range []string{"default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
			"img-src 'self' data: blob:", "media-src 'self' blob: data:", "connect-src 'self'",
			"worker-src 'self' blob:", "frame-ancestors 'self'", "object-src 'none'", "base-uri 'self'"} {
			if !strings.Contains(csp, d) {
				t.Errorf("%s: CSP lacks %q: %s", path, d, csp)
			}
		}
		if strings.Contains(csp, "unsafe-eval") || strings.Contains(csp, "script-src 'self' 'unsafe-inline'") {
			t.Errorf("CSP too weak: %s", csp)
		}
		checks := map[string]string{
			"X-Content-Type-Options":     "nosniff",
			"Referrer-Policy":            "no-referrer",
			"Cross-Origin-Opener-Policy": "same-origin",
			"X-Frame-Options":            "SAMEORIGIN",
		}
		for k, v := range checks {
			if hd.Get(k) != v {
				t.Errorf("%s: %s = %q, want %q", path, k, hd.Get(k), v)
			}
		}
		pp := hd.Get("Permissions-Policy")
		if !strings.Contains(pp, "gamepad=(self)") || !strings.Contains(pp, "fullscreen=(self)") || !strings.Contains(pp, "camera=()") {
			t.Errorf("Permissions-Policy: %s", pp)
		}
		if hd.Get("Strict-Transport-Security") != "" {
			t.Error("HSTS must not be sent over plain HTTP")
		}
	}
	// HSTS over TLS
	req := httptest.NewRequest("GET", "/", nil)
	req.TLS = &tls.ConnectionState{}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Header().Get("Strict-Transport-Security") != "max-age=31536000" {
		t.Errorf("HSTS: %q", w.Header().Get("Strict-Transport-Security"))
	}
	// configurable frame-ancestors
	_, h2 := newTestServer(t, func(c *config.Config) {
		c.HTTP.FrameAncestors = config.StringList{"'self'", "https://arcade.example.com"}
	})
	w = do(h2, "GET", "/", "", nil)
	if !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'self' https://arcade.example.com;") {
		t.Errorf("frame-ancestors: %s", w.Header().Get("Content-Security-Policy"))
	}
	if w.Header().Get("X-Frame-Options") != "" {
		t.Error("X-Frame-Options must be omitted when other origins may frame the game")
	}
}

func TestStaticFiles(t *testing.T) {
	_, h := newTestServer(t, nil)
	w := do(h, "GET", "/", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "BrickBreaker") {
		t.Fatalf("index: %d", w.Code)
	}
	if w.Header().Get("Cache-Control") != "no-cache" || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/html") {
		t.Errorf("index headers: %v", w.Header())
	}
	etag := w.Header().Get("ETag")
	if w := do(h, "GET", "/", "", map[string]string{"If-None-Match": etag}); w.Code != 304 {
		t.Errorf("revalidation: %d", w.Code)
	}

	w = do(h, "GET", "/assets/index-abc123.js", "", nil)
	if w.Code != 200 || w.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("asset: %d %v", w.Code, w.Header())
	}
	if !strings.HasPrefix(w.Header().Get("Content-Type"), "text/javascript") || w.Header().Get("Content-Encoding") != "" {
		t.Errorf("asset type/encoding: %v", w.Header())
	}
	plain := w.Body.String()
	w = do(h, "GET", "/assets/index-abc123.js", "", map[string]string{"Accept-Encoding": "br, gzip"})
	if w.Header().Get("Content-Encoding") != "gzip" || !strings.Contains(w.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("gzip not used: %v", w.Header())
	}
	zr, err := gzip.NewReader(w.Body)
	if err != nil {
		t.Fatal(err)
	}
	unz, _ := io.ReadAll(zr)
	if string(unz) != plain {
		t.Fatal("gzip body differs")
	}
	if w := do(h, "GET", "/assets/index-abc123.js", "", map[string]string{"Accept-Encoding": "gzip;q=0"}); w.Header().Get("Content-Encoding") != "" {
		t.Error("gzip;q=0 must disable gzip")
	}
	if w := do(h, "GET", "/assets/sprite-d4e5f6.png", "", map[string]string{"Accept-Encoding": "gzip"}); w.Header().Get("Content-Encoding") != "" {
		t.Error("images must not be gzipped")
	}
	if w := do(h, "GET", "/assets/index-abc123.js", "", map[string]string{"Range": "bytes=0-6"}); w.Code != 206 || w.Body.String() != "console" {
		t.Errorf("range: %d %q", w.Code, w.Body)
	}
	// ServeMux answers unclean paths with a redirect to the cleaned path.
	if w := do(h, "GET", "/assets/../../etc/passwd", "", nil); w.Code != 301 || w.Header().Get("Location") != "/etc/passwd" {
		t.Errorf("traversal: %d %v", w.Code, w.Header())
	}
	for _, p := range []string{"/.secret", "/missing.js", "/etc/passwd", "/assets/"} {
		if w := do(h, "GET", p, "", nil); w.Code != 404 {
			t.Errorf("%s: %d, want 404", p, w.Code)
		}
	}
	if w := do(h, "POST", "/index.html", "x", nil); w.Code != 405 {
		t.Errorf("POST static: %d", w.Code)
	}
}

func TestPlaceholderWithoutBuild(t *testing.T) {
	cfg := config.Defaults()
	store, _ := highscores.Open("", 10)
	s, err := New(Options{Config: &cfg, Files: fstest.MapFS{".gitkeep": {}}, Store: store,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	h := s.Handler()
	if w := do(h, "GET", "/", "", nil); w.Code != 503 || !strings.Contains(w.Body.String(), "make build") {
		t.Fatalf("placeholder: %d", w.Code)
	}
	if w := do(h, "GET", "/api/health", "", nil); w.Code != 200 {
		t.Fatal("API must work without the front-end")
	}
}

func TestSubmitAndList(t *testing.T) {
	_, h := newTestServer(t, nil)
	w := do(h, "POST", "/api/highscores", goodScore, map[string]string{
		"Content-Type": "application/json; charset=utf-8", "Origin": "http://example.com", "Sec-Fetch-Site": "same-origin"})
	if w.Code != 200 {
		t.Fatalf("submit: %d %s", w.Code, w.Body)
	}
	var res struct {
		Accepted bool               `json:"accepted"`
		Rank     int                `json:"rank"`
		Entries  []highscores.Entry `json:"entries"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if !res.Accepted || res.Rank != 1 || len(res.Entries) != 1 || res.Entries[0].Name != "Åsa" || res.Entries[0].Hero != "hedda" {
		t.Fatalf("%+v", res)
	}
	for _, q := range []string{"", "?variant=all&difficulty=all", "?variant=arkanoid&difficulty=normal", "?variant=arkanoid", "?difficulty=normal"} {
		w := do(h, "GET", "/api/highscores"+q, "", nil)
		var list struct{ Entries []map[string]any }
		if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil || w.Code != 200 || len(list.Entries) != 1 {
			t.Fatalf("list %q: %d %s", q, w.Code, w.Body)
		}
		e := list.Entries[0]
		for _, k := range []string{"name", "score", "level", "variant", "difficulty", "hero", "date", "durationMs"} {
			if _, ok := e[k]; !ok {
				t.Errorf("entry lacks %q", k)
			}
		}
		if len(e) != 8 {
			t.Errorf("entry has extra fields: %v", e)
		}
	}
	w = do(h, "GET", "/api/highscores?variant=zen&difficulty=easy", "", nil)
	if strings.TrimSpace(w.Body.String()) != `{"entries":[]}` {
		t.Fatalf("empty table: %s", w.Body)
	}
	if w := do(h, "GET", "/api/highscores?variant=nope", "", nil); w.Code != 400 {
		t.Fatalf("bad filter: %d", w.Code)
	}
}

func TestSubmitRejections(t *testing.T) {
	_, h := newTestServer(t, func(c *config.Config) { c.Scores.RatePerMinute = 600; c.Scores.RateBurst = 100 })
	cases := []struct {
		name string
		body string
		hdr  map[string]string
		code int
	}{
		{"no content type", goodScore, nil, 415},
		{"form content type", goodScore, map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, 415},
		{"text/plain (CORS simple request)", goodScore, map[string]string{"Content-Type": "text/plain"}, 415},
		{"cross-site fetch", goodScore, map[string]string{"Content-Type": "application/json", "Sec-Fetch-Site": "cross-site"}, 403},
		{"same-site other origin", goodScore, map[string]string{"Content-Type": "application/json", "Sec-Fetch-Site": "same-site"}, 403},
		{"foreign Origin", goodScore, map[string]string{"Content-Type": "application/json", "Origin": "https://evil.example"}, 403},
		{"null Origin", goodScore, map[string]string{"Content-Type": "application/json", "Origin": "null"}, 403},
		{"other port Origin", goodScore, map[string]string{"Content-Type": "application/json", "Origin": "http://example.com:9999"}, 200},
		{"bad json", `{"name":`, jsonHdr, 400},
		{"trailing data", goodScore + `{}`, jsonHdr, 400},
		{"wrong types", `{"name":"a","score":"10"}`, jsonHdr, 400},
		{"too large", `{"name":"` + strings.Repeat("a", 5000) + `"}`, jsonHdr, 413},
		{"invalid name", strings.Replace(goodScore, "Åsa", "\u202e\u200b", 1), jsonHdr, 400},
		{"invalid variant", strings.Replace(goodScore, "arkanoid", "pong", 1), jsonHdr, 400},
		{"implausible", strings.Replace(goodScore, `"score":4200`, `"score":99999999`, 1), jsonHdr, 400},
		{"too fast", strings.Replace(goodScore, `"durationMs":120000`, `"durationMs":100`, 1), jsonHdr, 400},
	}
	for _, c := range cases {
		w := do(h, "POST", "/api/highscores", c.body, c.hdr)
		if w.Code != c.code {
			t.Errorf("%s: %d, want %d (%s)", c.name, w.Code, c.code, w.Body)
		}
		if w.Code != 200 {
			var e map[string]string
			if json.Unmarshal(w.Body.Bytes(), &e) != nil || e["error"] == "" {
				t.Errorf("%s: no JSON error body: %s", c.name, w.Body)
			}
		}
	}
	// "other port Origin": a Host without port (rewritten by a proxy)
	// matches on the name; with an explicit Host port it must match exactly.
	req := httptest.NewRequest("POST", "/api/highscores", strings.NewReader(goodScore))
	req.Host = "example.com:8080"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://example.com:9999")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 403 {
		t.Errorf("port mismatch: %d", w.Code)
	}
	for _, m := range []string{"PUT", "DELETE", "PATCH"} {
		w := do(h, m, "/api/highscores", "", nil)
		if w.Code != 405 || !strings.Contains(w.Header().Get("Allow"), "POST") {
			t.Errorf("%s: %d %v", m, w.Code, w.Header())
		}
	}
	if w := do(h, "POST", "/api/health", "{}", jsonHdr); w.Code != 405 {
		t.Errorf("POST health: %d", w.Code)
	}
	if w := do(h, "GET", "/api/unknown", "", nil); w.Code != 404 {
		t.Errorf("unknown API: %d", w.Code)
	}
}

func TestRateLimit(t *testing.T) {
	_, h := newTestServer(t, func(c *config.Config) { c.Scores.RatePerMinute = 2; c.Scores.RateBurst = 2 })
	codes := []int{}
	for i := 0; i < 4; i++ {
		codes = append(codes, do(h, "POST", "/api/highscores", goodScore, jsonHdr).Code)
	}
	if codes[0] != 200 || codes[1] != 200 || codes[2] != 429 || codes[3] != 429 {
		t.Fatalf("codes %v", codes)
	}
	w := do(h, "POST", "/api/highscores", goodScore, jsonHdr)
	if w.Header().Get("Retry-After") == "" {
		t.Error("Retry-After missing")
	}
	// another client is not affected
	req := httptest.NewRequest("POST", "/api/highscores", strings.NewReader(goodScore))
	req.RemoteAddr = "198.51.100.7:1"
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("other client: %d", w.Code)
	}
	// GET is not limited
	for i := 0; i < 10; i++ {
		if w := do(h, "GET", "/api/highscores", "", nil); w.Code != 200 {
			t.Fatal("GET limited")
		}
	}
}

func TestRateLimitBehindProxy(t *testing.T) {
	_, h := newTestServer(t, func(c *config.Config) {
		c.Scores.RatePerMinute, c.Scores.RateBurst = 1, 1
		c.Proxy.Trust = true
	})
	post := func(remote, xff string) int {
		req := httptest.NewRequest("POST", "/api/highscores", strings.NewReader(goodScore))
		req.RemoteAddr = remote
		req.Header.Set("Content-Type", "application/json")
		if xff != "" {
			req.Header.Set("X-Forwarded-For", xff)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w.Code
	}
	// two players behind the trusted local proxy have separate buckets
	if post("127.0.0.1:1", "203.0.113.1") != 200 || post("127.0.0.1:1", "203.0.113.2") != 200 {
		t.Fatal("players behind the proxy share a bucket")
	}
	if post("127.0.0.1:1", "203.0.113.1") != 429 {
		t.Fatal("player 1 not limited")
	}
	// spoofed left-most entries do not help
	if post("127.0.0.1:1", "10.9.9.9, 203.0.113.1") != 429 {
		t.Fatal("spoofed X-Forwarded-For bypassed the limit")
	}
	// an untrusted peer cannot pick its key
	if post("198.51.100.9:1", "203.0.113.50") != 200 || post("198.51.100.9:1", "203.0.113.51") != 429 {
		t.Fatal("X-Forwarded-For from an untrusted peer was believed")
	}
}

func TestBodyLimitOnOtherRoutes(t *testing.T) {
	_, h := newTestServer(t, nil)
	big := bytes.Repeat([]byte("x"), MaxBody+1)
	req := httptest.NewRequest("GET", "/api/health", bytes.NewReader(big))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 413 {
		t.Fatalf("large body: %d", w.Code)
	}
}

func TestRedirectHandler(t *testing.T) {
	s, _ := newTestServer(t, nil)
	dir := t.TempDir()
	rh := s.RedirectHandler(8443, dir)
	w := do(rh, "GET", "http://game.example.com/play?x=1", "", nil)
	if w.Code != 308 || w.Header().Get("Location") != "https://game.example.com:8443/play?x=1" {
		t.Fatalf("redirect: %d %q", w.Code, w.Header().Get("Location"))
	}
	rh443 := s.RedirectHandler(443, "")
	req := httptest.NewRequest("GET", "/", nil)
	req.Host = "game.example.com:80"
	w = httptest.NewRecorder()
	rh443.ServeHTTP(w, req)
	if w.Header().Get("Location") != "https://game.example.com/" {
		t.Fatalf("443 redirect: %q", w.Header().Get("Location"))
	}
	req = httptest.NewRequest("GET", "/", nil)
	req.Host = "evil.example/<x>"
	w = httptest.NewRecorder()
	rh443.ServeHTTP(w, req)
	if w.Code != 400 {
		t.Fatalf("bad host: %d", w.Code)
	}
	if w := do(rh, "GET", "/.well-known/acme-challenge/../../etc/passwd", "", nil); w.Code == 200 {
		t.Fatal("ACME path traversal")
	}
	if w := do(rh, "GET", "/.well-known/acme-challenge/missing", "", nil); w.Code != 404 {
		t.Fatalf("missing token: %d", w.Code)
	}
}

func TestSameHost(t *testing.T) {
	cases := []struct {
		origin, host string
		want         bool
	}{
		{"example.com", "example.com", true},
		{"Example.COM:8080", "example.com:8080", true},
		{"example.com:8080", "example.com", true},
		{"example.com:8080", "example.com:8081", false},
		{"evil.com", "example.com", false},
		{"[::1]:8080", "[::1]:8080", true},
		{"[::1]:8080", "::1", true},
	}
	for _, c := range cases {
		if got := sameHost(c.origin, c.host); got != c.want {
			t.Errorf("sameHost(%q,%q) = %v", c.origin, c.host, got)
		}
	}
}
