package admin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/nuroqzavitex/payments/internal/platform/apperr"
	"github.com/nuroqzavitex/payments/internal/platform/httpx"
)

// Tokens are what signing in returns.
type Tokens struct {
	Access  string
	Refresh string
	Expires time.Time // the access token
}

// Auth signs people in, and out.
type Auth interface {
	Login(ctx context.Context, email, password string) (Tokens, error)
	Refresh(ctx context.Context, refreshToken string) (Tokens, error)
	Logout(ctx context.Context, t Tokens) error
}

// GatewayAuth signs people in through the public API, like any other client:
// its rate limit is what keeps someone from guessing a reviewer's password.
type GatewayAuth struct {
	BaseURL string // like http://localhost:8080
	Client  *http.Client
}

// Errors the browser sees.
var (
	errUnavailable = httpx.NewError(http.StatusBadGateway, "upstream_unavailable",
		"the service is unavailable, try again later")
	errTimeout = httpx.NewError(http.StatusGatewayTimeout, "upstream_timeout",
		"the service took too long to answer")
	errRateLimited = httpx.NewError(http.StatusTooManyRequests, "rate_limited",
		"too many attempts, try again in a minute")
	errCredentials = fmt.Errorf("%w: wrong email or password", apperr.ErrUnauthenticated)
)

func (a GatewayAuth) Login(ctx context.Context, email, password string) (Tokens, error) {
	t, err := a.tokens(ctx, "/v1/auth/login", map[string]string{"email": email, "password": password})
	if errors.Is(err, apperr.ErrUnauthenticated) {
		return Tokens{}, errCredentials
	}
	return t, err
}

func (a GatewayAuth) Refresh(ctx context.Context, refreshToken string) (Tokens, error) {
	return a.tokens(ctx, "/v1/auth/refresh", map[string]string{"refresh_token": refreshToken})
}

func (a GatewayAuth) Logout(ctx context.Context, t Tokens) error {
	resp, err := a.post(ctx, "/v1/auth/logout", t.Access, map[string]string{"refresh_token": t.Refresh})
	if err != nil {
		return err
	}
	return resp.Body.Close()
}

func (a GatewayAuth) tokens(ctx context.Context, path string, body any) (Tokens, error) {
	sent := time.Now() // the token's life starts before its answer arrives
	resp, err := a.post(ctx, path, "", body)
	if err != nil {
		return Tokens{}, err
	}
	defer resp.Body.Close()
	var t struct {
		Access    string `json:"access_token"`
		Refresh   string `json:"refresh_token"`
		ExpiresIn int    `json:"expires_in"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&t); err != nil {
		return Tokens{}, fmt.Errorf("auth: decode tokens: %w", err)
	}
	return Tokens{t.Access, t.Refresh, sent.Add(time.Duration(t.ExpiresIn) * time.Second)}, nil
}

// post sends body, and returns a successful answer. Anything else comes back
// as an error that's fit for the browser: the details are for our logs.
func (a GatewayAuth) post(ctx context.Context, path, token string, body any) (*http.Response, error) {
	b, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.BaseURL+path, bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(httpx.RequestIDHeader, httpx.RequestIDFrom(ctx))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := a.Client.Do(req)
	if err != nil {
		slog.WarnContext(ctx, "auth unavailable", "err", err)
		return nil, errUnavailable
	}
	if resp.StatusCode < 300 {
		return resp, nil
	}
	resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusUnauthorized, http.StatusUnprocessableEntity, http.StatusBadRequest:
		return nil, apperr.ErrUnauthenticated
	case http.StatusTooManyRequests:
		return nil, errRateLimited
	}
	slog.WarnContext(ctx, "auth failed", "path", path, "status", resp.StatusCode)
	return nil, errUnavailable
}
