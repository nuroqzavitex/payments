package admin

import (
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// newApp serves the web app's files. Its pages are routes in the browser, so
// any path without a file gets index.html, and the app takes it from there.
func newApp(files fs.FS) http.Handler {
	server := http.FileServerFS(files)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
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
