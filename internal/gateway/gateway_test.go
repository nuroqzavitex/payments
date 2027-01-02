package gateway_test

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/nuroqzavitex/payments/internal/gateway"
)

func TestProxy(t *testing.T) {
	t.Parallel()
	// A fake auth service, which answers with the headers it got.
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Got-Request-ID", r.Header.Get("X-Request-ID"))
		w.Header().Set("Got-Forwarded-For", r.Header.Get("X-Forwarded-For"))
	}))
	t.Cleanup(auth.Close)
	authURL, _ := url.Parse(auth.URL)
	gw := gateway.New(gateway.Config{AuthURL: authURL, Redis: testRedis(t), IPLimit: 10,
		UserLimit: 10, Logger: slog.New(slog.DiscardHandler)})

	req := httptest.NewRequest("POST", "/v1/auth/login", nil)
	req.RemoteAddr = "203.0.113.7:51234"
	req.Header.Set("X-Request-ID", "req-42")
	req.Header.Set("X-Forwarded-For", "6.6.6.6") // made up by the client
	rr := httptest.NewRecorder()
	gw.ServeHTTP(rr, req)

	// Auth gets our request ID and the real address. The client gets one ID back.
	got := rr.Header()
	if got.Get("Got-Request-ID") != "req-42" || got.Get("Got-Forwarded-For") != "203.0.113.7" {
		t.Errorf("auth got request ID %q from %q, want req-42 from 203.0.113.7",
			got.Get("Got-Request-ID"), got.Get("Got-Forwarded-For"))
	}
	if ids := got.Values("X-Request-ID"); len(ids) != 1 {
		t.Errorf("X-Request-ID = %v, want exactly one", ids)
	}
}

// TestApp checks that the web app gets its pages, and nothing of the API's.
func TestApp(t *testing.T) {
	t.Parallel()
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("auth " + r.Method))
	}))
	t.Cleanup(auth.Close)
	authURL, _ := url.Parse(auth.URL)
	gw := gateway.New(gateway.Config{AuthURL: authURL, Redis: testRedis(t), IPLimit: 100, UserLimit: 10,
		App:    fstest.MapFS{"index.html": {Data: []byte("the app")}},
		Logger: slog.New(slog.DiscardHandler)})

	tests := []struct {
		method, path, site string
		status             int
		body               string
	}{
		{"GET", "/", "", 200, "the app"},
		{"GET", "/transfers/42", "", 200, "the app"}, // a page in the app
		{"GET", "/v1/nope", "", 404, `"not_found"`},
		{"GET", "/internal/reviews", "", 404, `"not_found"`},
		{"POST", "/nope", "", 405, ""},
		{"GET", "/v1/wallets", "", 401, `"unauthenticated"`},
		{"GET", "/v1/transfers", "", 401, `"unauthenticated"`},
		{"POST", "/v1/auth/session", "same-origin", 200, "auth POST"},
		{"DELETE", "/v1/auth/session", "same-origin", 200, "auth DELETE"},
		{"POST", "/v1/auth/session/refresh", "cross-site", 403, ""},
		{"DELETE", "/v1/auth/session", "same-site", 403, ""},
	}
	for _, tt := range tests {
		req := httptest.NewRequest(tt.method, tt.path, nil)
		if tt.site != "" {
			req.Header.Set("Sec-Fetch-Site", tt.site)
		}
		rr := httptest.NewRecorder()
		gw.ServeHTTP(rr, req)
		if rr.Code != tt.status || !strings.Contains(rr.Body.String(), tt.body) {
			t.Errorf("%s %s: %d %s, want %d %s", tt.method, tt.path, rr.Code, rr.Body, tt.status, tt.body)
		}
		// Only the app may run scripts.
		csp := rr.Header().Get("Content-Security-Policy")
		if app := tt.body == "the app"; strings.Contains(csp, "default-src 'self'") != app {
			t.Errorf("%s %s: Content-Security-Policy = %q", tt.method, tt.path, csp)
		}
	}
}
