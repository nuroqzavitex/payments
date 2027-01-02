// Package webapp serves a web app's built files.
package webapp

import (
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// ContentSecurityPolicy lets an app load its own files, call its own origin,
// and nothing else: no inline scripts, no other sites, and nobody may frame it.
const ContentSecurityPolicy = "default-src 'self'; img-src 'self' data:; object-src 'none'; " +
	"base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

// Handler serves the app in files. Its pages are routes in the browser, so
// any path without a file gets index.html, and the app takes it from there.
func Handler(files fs.FS) http.Handler {
	server := http.FileServerFS(files)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Security-Policy", ContentSecurityPolicy)
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		// The build puts a hash in these names: a new version is a new file.
		if strings.HasPrefix(name, "assets/") {
			if _, err := fs.Stat(files, name); err == nil {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			server.ServeHTTP(w, r)
			return
		}
		if info, err := fs.Stat(files, name); err == nil && !info.IsDir() && name != "index.html" {
			server.ServeHTTP(w, r)
			return
		}
		index, err := fs.ReadFile(files, "index.html")
		if err != nil {
			http.Error(w, "The web app isn't in this build: run make web, then build again.", http.StatusNotFound)
			return
		}
		// index.html names the current files: always ask for the latest.
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(index)
	})
}
