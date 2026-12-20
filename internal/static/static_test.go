package static

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func get(h http.Handler, path string, hdr map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", path, nil)
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

// A -static directory is re-read when a file changes (development).
func TestDiskReload(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "index.html")
	_ = os.WriteFile(p, []byte("one"), 0o644)
	h := New(os.DirFS(dir), false, true)
	if !h.HasIndex() {
		t.Fatal("index not found")
	}
	w := get(h, "/", nil)
	if w.Body.String() != "one" || w.Header().Get("Last-Modified") == "" {
		t.Fatalf("%q %v", w.Body, w.Header())
	}
	etag := w.Header().Get("ETag")
	_ = os.WriteFile(p, []byte("two!"), 0o644)
	_ = os.Chtimes(p, time.Now().Add(time.Minute), time.Now().Add(time.Minute))
	w = get(h, "/", map[string]string{"If-None-Match": etag})
	if w.Code != 200 || w.Body.String() != "two!" {
		t.Fatalf("not reloaded: %d %q", w.Code, w.Body)
	}
}

func TestPrecompressedAndSubdirIndex(t *testing.T) {
	dir := t.TempDir()
	big := make([]byte, 4096)
	for i := range big {
		big[i] = 'a'
	}
	_ = os.MkdirAll(filepath.Join(dir, "help"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "help", "index.html"), []byte("help"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "app.js"), big, 0o644)
	_ = os.WriteFile(filepath.Join(dir, "app.js.gz"), gzipBytes(big), 0o644)
	h := New(os.DirFS(dir), true, true)
	if w := get(h, "/help", nil); w.Code != 301 || w.Header().Get("Location") != "/help/" {
		t.Fatalf("dir redirect: %d %v", w.Code, w.Header())
	}
	if w := get(h, "/help/", nil); w.Body.String() != "help" {
		t.Fatalf("dir index: %q", w.Body)
	}
	w := get(h, "/app.js", map[string]string{"Accept-Encoding": "gzip"})
	if w.Header().Get("Content-Encoding") != "gzip" || w.Body.Len() >= len(big) {
		t.Fatalf("precompressed: %v %d", w.Header(), w.Body.Len())
	}
	if w := get(h, "/app.js.gz", nil); w.Code != 200 {
		t.Fatalf("the .gz file itself is a normal file: %d", w.Code)
	}
}

func TestCompressionOff(t *testing.T) {
	dir := t.TempDir()
	big := make([]byte, 4096)
	_ = os.WriteFile(filepath.Join(dir, "a.css"), big, 0o644)
	h := New(os.DirFS(dir), true, false)
	if w := get(h, "/a.css", map[string]string{"Accept-Encoding": "gzip"}); w.Header().Get("Content-Encoding") != "" {
		t.Fatal("compression must be off")
	}
}
