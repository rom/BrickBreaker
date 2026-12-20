// Package static serves the front-end build (Vite output) with sensible
// caching: content-hashed files under assets/ are immutable for a year,
// everything else (index.html in particular) must be revalidated. Files are
// served with a strong ETag, optional gzip (precompressed NAME.gz siblings
// are preferred, otherwise compressed once and cached) and Range support.
package static

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"sync"
	"time"
)

// Extra MIME types that Go's built-in table lacks. Registering them also
// loads the system MIME tables now, before the process is sandboxed.
func init() {
	for ext, typ := range map[string]string{
		".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
		".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg",
		".wav": "audio/wav", ".m4a": "audio/mp4", ".flac": "audio/flac", ".webm": "video/webm", ".mp4": "video/mp4",
		".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".ktx2": "image/ktx2",
		".webmanifest": "application/manifest+json", ".ico": "image/x-icon",
		".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
		".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8",
		".json": "application/json", ".map": "application/json", ".wasm": "application/wasm",
		".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".avif": "image/avif", ".webp": "image/webp",
	} {
		_ = mime.AddExtensionType(ext, typ)
	}
}

// maxCached is the largest file kept in memory; bigger files are streamed.
const maxCached = 16 << 20

// minCompress: smaller files are not worth compressing.
const minCompress = 1024

// Handler serves files from an fs.FS.
type Handler struct {
	fsys fs.FS
	// immutable: the file system never changes (embedded build), so file
	// contents can be cached without re-checking.
	immutable bool
	compress  bool

	mu    sync.Mutex
	cache map[string]*asset
}

type asset struct {
	data    []byte
	gz      []byte // nil = not compressible / not worth it
	etag    string
	ctype   string
	modTime time.Time
	size    int64
}

// New returns a handler for fsys. immutable enables unconditional caching
// (use it for embedded files); compress enables gzip.
func New(fsys fs.FS, immutable, compress bool) *Handler {
	return &Handler{fsys: fsys, immutable: immutable, compress: compress, cache: map[string]*asset{}}
}

// HasIndex reports whether the file system contains index.html.
func (h *Handler) HasIndex() bool {
	st, err := fs.Stat(h.fsys, "index.html")
	return err == nil && !st.IsDir()
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	clean := path.Clean("/" + r.URL.Path)
	name := strings.TrimPrefix(clean, "/")
	if strings.HasSuffix(r.URL.Path, "/") || name == "" {
		name = path.Join(name, "index.html")
	}
	for _, seg := range strings.Split(name, "/") {
		if strings.HasPrefix(seg, ".") { // dotfiles, .git, ...
			http.NotFound(w, r)
			return
		}
	}
	st, err := fs.Stat(h.fsys, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if st.IsDir() {
		if _, err := fs.Stat(h.fsys, path.Join(name, "index.html")); err == nil {
			http.Redirect(w, r, path.Base(clean)+"/", http.StatusMovedPermanently)
			return
		}
		http.NotFound(w, r)
		return
	}

	hdr := w.Header()
	switch {
	case strings.HasPrefix(name, "assets/"):
		// Vite puts a content hash into every file name under assets/.
		hdr.Set("Cache-Control", "public, max-age=31536000, immutable")
	default:
		hdr.Set("Cache-Control", "no-cache")
	}

	if st.Size() > maxCached {
		h.stream(w, r, name, st)
		return
	}
	a, err := h.load(name, st)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	hdr.Set("Content-Type", a.ctype)
	body, etag := a.data, a.etag
	if a.gz != nil {
		hdr.Add("Vary", "Accept-Encoding")
		if acceptsGzip(r) {
			body = a.gz
			etag = strings.TrimSuffix(a.etag, `"`) + `-gz"`
			hdr.Set("Content-Encoding", "gzip")
		}
	}
	hdr.Set("ETag", etag)
	http.ServeContent(w, r, name, a.modTime, bytes.NewReader(body))
}

func (h *Handler) stream(w http.ResponseWriter, r *http.Request, name string, st fs.FileInfo) {
	f, err := h.fsys.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	rs, ok := f.(io.ReadSeeker)
	if !ok {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", contentType(name, nil))
	http.ServeContent(w, r, name, st.ModTime(), rs)
}

// load returns the cached asset, (re)reading it when needed.
func (h *Handler) load(name string, st fs.FileInfo) (*asset, error) {
	h.mu.Lock()
	a := h.cache[name]
	h.mu.Unlock()
	if a != nil && (h.immutable || (a.modTime.Equal(st.ModTime()) && a.size == st.Size())) {
		return a, nil
	}
	data, err := fs.ReadFile(h.fsys, name)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(data)
	a = &asset{
		data:    data,
		etag:    `"` + hex.EncodeToString(sum[:12]) + `"`,
		ctype:   contentType(name, data),
		modTime: st.ModTime(),
		size:    st.Size(),
	}
	if h.compress && len(data) >= minCompress && compressible(a.ctype) {
		if pre, err := fs.ReadFile(h.fsys, name+".gz"); err == nil && validGzip(pre) {
			a.gz = pre
		} else if gz := gzipBytes(data); len(gz) < len(data)*9/10 {
			a.gz = gz
		}
	}
	h.mu.Lock()
	h.cache[name] = a
	h.mu.Unlock()
	return a, nil
}

func contentType(name string, data []byte) string {
	if t := mime.TypeByExtension(path.Ext(name)); t != "" {
		return t
	}
	if data != nil {
		return http.DetectContentType(data)
	}
	return "application/octet-stream"
}

func compressible(ctype string) bool {
	t, _, _ := strings.Cut(ctype, ";")
	switch strings.TrimSpace(t) {
	case "text/html", "text/css", "text/javascript", "text/plain", "application/javascript",
		"application/json", "application/manifest+json", "image/svg+xml", "model/gltf+json",
		"application/wasm", "font/ttf", "font/otf", "application/xml", "text/xml", "image/x-icon":
		return true
	}
	return false
}

func gzipBytes(data []byte) []byte {
	var b bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&b, gzip.BestCompression)
	_, _ = zw.Write(data)
	_ = zw.Close()
	return b.Bytes()
}

func validGzip(b []byte) bool {
	zr, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return false
	}
	_, err = io.Copy(io.Discard, zr)
	return err == nil || errors.Is(err, io.EOF)
}

// acceptsGzip parses Accept-Encoding (gzip with q > 0).
func acceptsGzip(r *http.Request) bool {
	for _, v := range r.Header.Values("Accept-Encoding") {
		for _, part := range strings.Split(v, ",") {
			enc, params, _ := strings.Cut(strings.TrimSpace(part), ";")
			if !strings.EqualFold(strings.TrimSpace(enc), "gzip") {
				continue
			}
			params = strings.ReplaceAll(params, " ", "")
			return params != "q=0" && params != "q=0.0" && params != "q=0.00" && params != "q=0.000"
		}
	}
	return false
}
