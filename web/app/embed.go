// Package web holds our customers' web app, built by make web, so the
// gateway serves it from its one binary.
package web

import (
	"embed"
	"io/fs"
)

// The app's files. Before the first build there's only .gitkeep: Go code
// compiles without Node, and the gateway says what's missing.
//
//go:embed all:dist
var dist embed.FS

// App is the built web app, with index.html at its root.
func App() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err) // only for a name that isn't a valid path
	}
	return sub
}
