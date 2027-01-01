package admin

import (
	"context"
	"crypto/ed25519"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/nuroqzavitex/payments/internal/platform/apperr"
	"github.com/nuroqzavitex/payments/internal/platform/authn"
)

// fakeAuth signs tokens like the auth service does, with the roles it's told.
type fakeAuth struct {
	key ed25519.PrivateKey

	mu         sync.Mutex
	user       uuid.UUID
	roles      []string
	ttl        time.Duration
	refreshErr error
	refreshes  int
	loggedOut  int
}

func (a *fakeAuth) tokens() (Tokens, error) {
	now := time.Now()
	token := jwt.NewWithClaims(jwt.SigningMethodEdDSA, authn.Claims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer: authn.Issuer, Audience: jwt.ClaimStrings{authn.Audience}, Subject: a.user.String(),
			IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour)),
		},
		Roles: a.roles,
	})
	token.Header["kid"] = authn.KeyID(a.key.Public().(ed25519.PublicKey))
	signed, err := token.SignedString(a.key)
	return Tokens{Access: signed, Refresh: fmt.Sprintf("refresh-%d", a.refreshes), Expires: now.Add(a.ttl)}, err
}

func (a *fakeAuth) Login(_ context.Context, _, password string) (Tokens, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if password != "correct" {
		return Tokens{}, errCredentials
	}
	return a.tokens()
}

// Refresh takes each refresh token once, like the real one.
func (a *fakeAuth) Refresh(_ context.Context, refresh string) (Tokens, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.refreshErr != nil {
		return Tokens{}, a.refreshErr
	}
	if refresh != fmt.Sprintf("refresh-%d", a.refreshes) {
		return Tokens{}, apperr.ErrUnauthenticated
	}
	a.refreshes++
	a.ttl = time.Hour
	return a.tokens()
}

func (a *fakeAuth) Logout(context.Context, Tokens) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.loggedOut++
	return nil
}

type adminTest struct {
	h        http.Handler
	auth     *fakeAuth
	sessions *Sessions
	mu       sync.Mutex
	upstream []*http.Request // what reached a service behind us
	bodies   []string
}

func newAdmin(t *testing.T) *adminTest {
	t.Helper()
	pub, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	a := &adminTest{
		auth:     &fakeAuth{key: key, user: uuid.New(), roles: []string{Role}, ttl: time.Hour},
		sessions: NewSessions(30*time.Minute, 12*time.Hour),
	}
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		a.mu.Lock()
		defer a.mu.Unlock()
		a.upstream, a.bodies = append(a.upstream, r), append(a.bodies, string(body))
		io.WriteString(w, `{"from":"upstream"}`)
	}))
	t.Cleanup(service.Close)
	target, _ := url.Parse(service.URL)
	a.h = New(Config{
		Auth: a.auth, Verifier: authn.NewVerifier(pub), Sessions: a.sessions,
		Transfer: target, TransferTransport: http.DefaultTransport,
		Wallet: target, WalletTransport: http.DefaultTransport,
		App: fstest.MapFS{
			"index.html":       {Data: []byte("<!doctype html>the app")},
			"assets/app-1a.js": {Data: []byte("console.log(1)")},
		},
		Logger: slog.New(slog.DiscardHandler),
	})
	return a
}

// do sends a request, with the session cookie if there is one.
func (a *adminTest) do(method, target, body string, cookie *http.Cookie) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, target, strings.NewReader(body))
	if cookie != nil {
		r.AddCookie(cookie)
	}
	rr := httptest.NewRecorder()
	a.h.ServeHTTP(rr, r)
	return rr
}

const login = `{"email": "dana@example.com", "password": "correct"}`

func (a *adminTest) signIn(t *testing.T) *http.Cookie {
	t.Helper()
	rr := a.do("POST", "/api/session", login, nil)
	cookies := rr.Result().Cookies()
	if rr.Code != http.StatusOK || len(cookies) != 1 {
		t.Fatalf("sign in: %d %s, cookies %v", rr.Code, rr.Body, cookies)
	}
	return cookies[0]
}

func TestSignIn(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name      string
		body      string
		roles     []string
		status    int
		loggedOut int
	}{
		{"a reviewer", login, []string{Role}, http.StatusOK, 0},
		{"wrong password", `{"email": "dana@example.com", "password": "guess"}`, []string{Role}, http.StatusUnauthorized, 0},
		{"no password", `{"email": "dana@example.com"}`, []string{Role}, http.StatusUnprocessableEntity, 0},
		// A customer's tokens are given back at once: nobody will use them.
		{"a customer", login, nil, http.StatusForbidden, 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			a := newAdmin(t)
			a.auth.roles = tt.roles
			rr := a.do("POST", "/api/session", tt.body, nil)
			if rr.Code != tt.status || a.auth.loggedOut != tt.loggedOut {
				t.Errorf("%d, %d logouts; want %d, %d: %s", rr.Code, a.auth.loggedOut, tt.status, tt.loggedOut, rr.Body)
			}
			cookies := rr.Result().Cookies()
			if tt.status != http.StatusOK {
				if len(cookies) != 0 {
					t.Errorf("cookies = %v, want none", cookies)
				}
				return
			}
			if c := cookies[0]; !c.HttpOnly || c.SameSite != http.SameSiteStrictMode {
				t.Errorf("cookie = %v, want it HttpOnly and SameSite=Strict", c)
			}
			if strings.Contains(rr.Body.String(), "token") {
				t.Errorf("body = %s, want no tokens in the browser", rr.Body)
			}
		})
	}
}

func TestSecureCookie(t *testing.T) {
	t.Parallel()
	c := (&server{secure: true}).cookie("x")
	if err := c.Valid(); err != nil || !c.Secure || !strings.HasPrefix(c.Name, "__Host-") {
		t.Errorf("cookie = %v, %v; want it Secure, with the __Host- prefix", c, err)
	}
}

func TestProxy(t *testing.T) {
	t.Parallel()
	a := newAdmin(t)
	id := uuid.NewString()

	if rr := a.do("GET", "/api/reviews", "", nil); rr.Code != http.StatusUnauthorized {
		t.Errorf("without a session: %d, want 401", rr.Code)
	}
	if rr := a.do("GET", "/api/reviews", "", &http.Cookie{Name: "admin_session", Value: "made-up"}); rr.Code != http.StatusUnauthorized {
		t.Errorf("with a made-up session: %d, want 401", rr.Code)
	}
	if len(a.upstream) != 0 {
		t.Fatalf("%d requests went upstream without a session", len(a.upstream))
	}

	cookie := a.signIn(t)
	tests := []struct{ method, path, body, want string }{
		{"GET", "/api/reviews?limit=5", "", "/internal/reviews?limit=5"},
		{"GET", "/api/transfers/" + id, "", "/internal/transfers/" + id},
		{"POST", "/api/transfers/" + id + "/approve", `{"note":"ok"}`, "/internal/transfers/" + id + "/approve"},
		{"POST", "/api/transfers/" + id + "/reject", `{"note":"no"}`, "/internal/transfers/" + id + "/reject"},
		{"GET", "/api/reconciliation", "", "/internal/reconciliation"},
	}
	for i, tt := range tests {
		rr := a.do(tt.method, tt.path, tt.body, cookie)
		if rr.Code != http.StatusOK || rr.Header().Get("Cache-Control") != "no-store" || len(a.upstream) != i+1 {
			t.Fatalf("%s %s: %d, Cache-Control %q, %d requests upstream", tt.method, tt.path, rr.Code,
				rr.Header().Get("Cache-Control"), len(a.upstream))
		}
		got := a.upstream[i]
		if got.Method != tt.method || got.URL.String() != tt.want || a.bodies[i] != tt.body {
			t.Errorf("upstream got %s %s %q, want %s %s %q", got.Method, got.URL, a.bodies[i], tt.method, tt.want, tt.body)
		}
		if !strings.HasPrefix(got.Header.Get("Authorization"), "Bearer ey") || got.Header.Get("Cookie") != "" {
			t.Errorf("upstream headers = %v, want a token, and no cookie", got.Header)
		}
	}
}

// TestProxyOnlyListedRoutes tries to reach internal routes that the app
// doesn't need, like the profiler.
func TestProxyOnlyListedRoutes(t *testing.T) {
	t.Parallel()
	a := newAdmin(t)
	cookie := a.signIn(t)
	for _, target := range []string{
		"/api/debug/pprof/",
		"/api/trial-balance.csv",
		"/api/transfers/nope",
		"/api/transfers/..%2Fdebug%2Fpprof%2Fheap",
		"/api/transfers/%2e%2e%2fdebug",
	} {
		if rr := a.do("GET", target, "", cookie); rr.Code != http.StatusNotFound || len(a.upstream) != 0 {
			t.Errorf("GET %s: %d, %d requests upstream; want 404, and none", target, rr.Code, len(a.upstream))
		}
	}
}

func TestCrossOriginRefused(t *testing.T) {
	t.Parallel()
	a := newAdmin(t)
	r := httptest.NewRequest("POST", "/api/transfers/"+uuid.NewString()+"/approve", strings.NewReader(`{"note":"x"}`))
	r.AddCookie(a.signIn(t))
	r.Header.Set("Origin", "https://evil.example")
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	rr := httptest.NewRecorder()
	a.h.ServeHTTP(rr, r)
	if rr.Code != http.StatusForbidden || len(a.upstream) != 0 {
		t.Errorf("another site's approval: %d, %d requests upstream; want 403, and none", rr.Code, len(a.upstream))
	}
}

// TestRefreshOnce sends many requests with an expired token at once. A
// refresh token works once: a second use would sign the reviewer out.
func TestRefreshOnce(t *testing.T) {
	t.Parallel()
	a := newAdmin(t)
	a.auth.ttl = time.Second // within refreshBefore: expired, to us
	cookie := a.signIn(t)
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			if rr := a.do("GET", "/api/reviews", "", cookie); rr.Code != http.StatusOK {
				t.Errorf("status = %d, want 200: %s", rr.Code, rr.Body)
			}
		})
	}
	wg.Wait()
	if a.auth.refreshes != 1 {
		t.Errorf("%d refreshes, want 1", a.auth.refreshes)
	}
}

func TestRefreshFails(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name   string
		change func(*fakeAuth)
		status int // of the request that needs a refresh
		after  int // and of the next one, once auth is well again
	}{
		{"revoked", func(a *fakeAuth) { a.refreshErr = apperr.ErrUnauthenticated }, 401, 401},
		{"no longer a reviewer", func(a *fakeAuth) { a.roles = nil }, 401, 401},
		// Auth being down for a while signs nobody out.
		{"auth down", func(a *fakeAuth) { a.refreshErr = errUnavailable }, 502, 200},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			a := newAdmin(t)
			a.auth.ttl = time.Second
			cookie := a.signIn(t)
			tt.change(a.auth)
			if rr := a.do("GET", "/api/reviews", "", cookie); rr.Code != tt.status {
				t.Errorf("status = %d, want %d", rr.Code, tt.status)
			}
			a.auth.refreshErr, a.auth.roles = nil, []string{Role}
			if rr := a.do("GET", "/api/reviews", "", cookie); rr.Code != tt.after {
				t.Errorf("then: status = %d, want %d", rr.Code, tt.after)
			}
		})
	}
}

func TestSessionEnds(t *testing.T) {
	t.Parallel()
	whoami := func(a *adminTest, c *http.Cookie) int { return a.do("GET", "/api/session", "", c).Code }

	t.Run("signed out", func(t *testing.T) {
		t.Parallel()
		a := newAdmin(t)
		cookie := a.signIn(t)
		if code := whoami(a, cookie); code != http.StatusOK {
			t.Fatalf("signed in: %d, want 200", code)
		}
		if rr := a.do("DELETE", "/api/session", "", cookie); rr.Code != http.StatusNoContent || a.auth.loggedOut != 1 {
			t.Errorf("sign out: %d, %d logouts; want 204, 1", rr.Code, a.auth.loggedOut)
		}
		if code := whoami(a, cookie); code != http.StatusUnauthorized {
			t.Errorf("signed out: %d, want 401", code)
		}
	})
	t.Run("idle", func(t *testing.T) {
		t.Parallel()
		a := newAdmin(t)
		cookie, now := a.signIn(t), time.Now()
		a.sessions.now = func() time.Time { return now.Add(29 * time.Minute) }
		if code := whoami(a, cookie); code != http.StatusOK {
			t.Errorf("after 29 minutes: %d, want 200", code)
		}
		a.sessions.now = func() time.Time { return now.Add(60 * time.Minute) }
		if code := whoami(a, cookie); code != http.StatusUnauthorized {
			t.Errorf("after 31 idle minutes: %d, want 401", code)
		}
	})
	t.Run("polling with nobody there", func(t *testing.T) {
		t.Parallel()
		a := newAdmin(t)
		cookie, now := a.signIn(t), time.Now()
		var codes []int
		for _, d := range []time.Duration{20 * time.Minute, 40 * time.Minute} {
			a.sessions.now = func() time.Time { return now.Add(d) }
			r := httptest.NewRequest("GET", "/api/session", nil)
			r.AddCookie(cookie)
			r.Header.Set("X-Unattended", "1")
			rr := httptest.NewRecorder()
			a.h.ServeHTTP(rr, r)
			codes = append(codes, rr.Code)
		}
		if codes[0] != http.StatusOK || codes[1] != http.StatusUnauthorized {
			t.Errorf("after 20 and 40 minutes: %v, want 200, then 401", codes)
		}
	})
	t.Run("busy, for too long", func(t *testing.T) {
		t.Parallel()
		a := newAdmin(t)
		cookie, now := a.signIn(t), time.Now()
		var code int
		for d := time.Duration(0); d <= 12*time.Hour+20*time.Minute; d += 20 * time.Minute {
			a.sessions.now = func() time.Time { return now.Add(d) }
			code = whoami(a, cookie)
		}
		if code != http.StatusUnauthorized {
			t.Errorf("after 12 hours: %d, want 401", code)
		}
	})
}

func TestApp(t *testing.T) {
	t.Parallel()
	a := newAdmin(t)
	tests := []struct {
		path, body, cache string
		status            int
	}{
		{"/", "the app", "no-cache", 200},
		{"/transfers/" + uuid.NewString(), "the app", "no-cache", 200}, // a page in the app
		{"/index.html", "the app", "no-cache", 200},
		{"/assets/app-1a.js", "console.log", "public, max-age=31536000, immutable", 200},
		{"/assets/app-old.js", "", "", 404}, // never index.html instead of a script
	}
	for _, tt := range tests {
		rr := a.do("GET", tt.path, "", nil)
		if rr.Code != tt.status || !strings.Contains(rr.Body.String(), tt.body) || rr.Header().Get("Cache-Control") != tt.cache {
			t.Errorf("GET %s: %d %q, Cache-Control %q", tt.path, rr.Code, rr.Body, rr.Header().Get("Cache-Control"))
		}
		if !strings.Contains(rr.Header().Get("Content-Security-Policy"), "default-src 'self'") {
			t.Errorf("GET %s: no Content-Security-Policy", tt.path)
		}
	}
}
