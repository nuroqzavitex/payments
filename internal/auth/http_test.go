package auth_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nuroqzavitex/payments/internal/auth"
)

// TestSession follows a browser's session: the page never sees the refresh
// token, and every refresh replaces the cookie.
func TestSession(t *testing.T) {
	t.Parallel()
	svc, verifier := newService(t)
	email := newUser(t, svc)
	mux := http.NewServeMux()
	auth.NewHandler(svc, verifier, true).Register(mux)
	send := func(method, path, body string, c *http.Cookie) (*httptest.ResponseRecorder, *http.Cookie) {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if c != nil {
			r.AddCookie(c)
		}
		rr := httptest.NewRecorder()
		mux.ServeHTTP(rr, r)
		if strings.Contains(rr.Body.String(), "refresh_token") {
			t.Errorf("%s %s: %s, want no refresh token in the body", method, path, rr.Body)
		}
		if cookies := rr.Result().Cookies(); len(cookies) == 1 {
			return rr, cookies[0]
		}
		return rr, nil
	}

	body := fmt.Sprintf(`{"email": %q, "password": "not the password"}`, email)
	if rr, c := send("POST", "/v1/auth/session", body, nil); rr.Code != http.StatusUnauthorized || c != nil {
		t.Errorf("wrong password: %d, cookie %v; want 401, and none", rr.Code, c)
	}
	body = fmt.Sprintf(`{"email": %q, "password": %q}`, email, password)
	rr, first := send("POST", "/v1/auth/session", body, nil)
	if rr.Code != http.StatusOK || first == nil || !strings.Contains(rr.Body.String(), "access_token") {
		t.Fatalf("sign in: %d %s, cookie %v", rr.Code, rr.Body, first)
	}
	if !first.HttpOnly || !first.Secure || first.SameSite != http.SameSiteStrictMode || first.Path != "/v1/auth/session" {
		t.Errorf("cookie = %v, want it HttpOnly, Secure, SameSite=Strict, and only for the session", first)
	}

	rr, second := send("POST", "/v1/auth/session/refresh", "", first)
	if rr.Code != http.StatusOK || second == nil || second.Value == first.Value {
		t.Fatalf("refresh: %d, cookie %v; want 200, and a new one", rr.Code, second)
	}
	if rr, _ := send("POST", "/v1/auth/session/refresh", "", nil); rr.Code != http.StatusUnauthorized {
		t.Errorf("refresh without a cookie: %d, want 401", rr.Code)
	}

	if rr, c := send("DELETE", "/v1/auth/session", "", second); rr.Code != http.StatusNoContent || c == nil || c.MaxAge >= 0 {
		t.Errorf("sign out: %d, cookie %v; want 204, and the cookie deleted", rr.Code, c)
	}
	if rr, c := send("POST", "/v1/auth/session/refresh", "", second); rr.Code != http.StatusUnauthorized || c == nil || c.MaxAge >= 0 {
		t.Errorf("refresh after signing out: %d, cookie %v; want 401, and the cookie deleted", rr.Code, c)
	}
}
