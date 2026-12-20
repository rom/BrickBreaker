// Package web embeds the compiled front-end (web/dist, produced by Vite).
//
// web/dist/.gitkeep is committed so that this package (and therefore
// `go build`, `go vet` and `go test`) compiles on a fresh checkout before the
// front-end has been built. A binary built that way serves a placeholder
// page that explains how to build the front-end; `make build` runs the
// Vite build first (and restores .gitkeep, which Vite's emptyOutDir
// removes). See docs/INSTALL.md.
package web

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

// Dist returns the embedded front-end build rooted at dist/.
func Dist() (fs.FS, error) {
	return fs.Sub(dist, "dist")
}
