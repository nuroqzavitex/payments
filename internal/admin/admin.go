// Package admin is the back office: it serves the reviewers' web app, and the
// API behind it. It holds no business rules, and no data but who's signed in.
// Our services decide everything, and check the reviewer's token themselves.
package admin

import (
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"

	"github.com/google/uuid"
	"github.com/nuroqzavitex/payments/internal/platform/apperr"
	"github.com/nuroqzavitex/payments/internal/platform/authn"
	"github.com/nuroqzavitex/payments/internal/platform/httpx"
)

// Role is what a user needs to sign in here.
const Role = "reviewer"

// Config is what the back office needs: where to sign people in, the
// services it shows, and the web app itself.
type Config struct {
	Auth     Auth
	Verifier *authn.Verifier
	Sessions *Sessions

	Transfer          *url.URL          // the transfer service's internal API
	TransferTransport http.RoundTripper // over mTLS, as ops
	Wallet            *url.URL          // the wallet's internal API
	WalletTransport   http.RoundTripper

	App    fs.FS // the built web app
	Secure bool  // behind HTTPS: the session cookie never travels without it
	Logger *slog.Logger
}

// New returns the back office's handler.
func New(cfg Config) http.Handler {
	s := &server{auth: cfg.Auth, verifier: cfg.Verifier, sessions: cfg.Sessions, secure: cfg.Secure}
	transfers := s.signedIn(newProxy(cfg.Transfer, cfg.TransferTransport))
	wallet := s.signedIn(newProxy(cfg.Wallet, cfg.WalletTransport))

	api := http.NewServeMux()
	api.Handle("POST /api/session", httpx.HandlerFunc(s.signIn))
	api.Handle("GET /api/session", s.signedIn(httpx.HandlerFunc(s.whoami)))
	api.Handle("DELETE /api/session", httpx.HandlerFunc(s.signOut))
	// Each of these is /internal/... on the service behind it. They're listed
	// one by one: a new internal route, like the profiler, isn't ours to open.
	api.Handle("GET /api/reviews", transfers)
	api.Handle("GET /api/transfers/{id}", validID(transfers))
	api.Handle("POST /api/transfers/{id}/approve", validID(transfers))
	api.Handle("POST /api/transfers/{id}/reject", validID(transfers))
	api.Handle("GET /api/reconciliation", wallet)
	api.HandleFunc("/", httpx.NotFound)

	mux := http.NewServeMux()
	mux.Handle("/api/", noStore(limitBody(httpx.Routes(api))))
	mux.Handle("/", newApp(cfg.App))

	return httpx.Chain(httpx.Routes(mux),
		httpx.Observe(),
		httpx.RequestID,
		httpx.AccessLog(cfg.Logger),
		httpx.Recover(cfg.Logger),
		secureHeaders,
		// Another site's page can't make a reviewer's browser approve anything.
		http.NewCrossOriginProtection().Handler,
	)
}

// validID only lets UUIDs through as {id}. An ID goes into another service's
// URL, and one like ..%2Fdebug would change which route it names.
func validID(next http.Handler) http.Handler {
	return httpx.HandlerFunc(func(w http.ResponseWriter, r *http.Request) error {
		if err := uuid.Validate(r.PathValue("id")); err != nil {
			return fmt.Errorf("transfer %w", apperr.ErrNotFound)
		}
		next.ServeHTTP(w, r)
		return nil
	})
}

// noStore keeps customers' transfers out of every cache, the browser's too.
func noStore(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

// limitBody caps request bodies, the proxied ones too: a note is short.
func limitBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
		next.ServeHTTP(w, r)
	})
}

// secureHeaders lets the app load its own files, call its own API, and
// nothing else: no inline scripts, no other sites, and nobody may frame it.
func secureHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; object-src 'none'; "+
			"base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		// Browsers only heed it over HTTPS.
		h.Set("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
		next.ServeHTTP(w, r)
	})
}
