package admin

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/nuroqzavitex/payments/internal/platform/apperr"
	"github.com/nuroqzavitex/payments/internal/platform/authn"
	"github.com/nuroqzavitex/payments/internal/platform/httpx"
)

type server struct {
	auth     Auth
	verifier *authn.Verifier
	sessions *Sessions
	secure   bool
}

type userResponse struct {
	ID    uuid.UUID `json:"id"`
	Email string    `json:"email"`
}

// cookie is the session cookie, with value. JavaScript can't read it, and
// other sites' requests don't carry it. Over HTTPS, its __Host- prefix makes
// browsers refuse one set by a subdomain, or without Secure.
func (s *server) cookie(value string) *http.Cookie {
	name := "admin_session"
	if s.secure {
		name = "__Host-" + name
	}
	return &http.Cookie{
		Name: name, Value: value, Path: "/",
		HttpOnly: true, Secure: s.secure, SameSite: http.SameSiteStrictMode,
	}
}

func (s *server) sessionID(r *http.Request) string {
	c, err := r.Cookie(s.cookie("").Name)
	if err != nil {
		return ""
	}
	return c.Value
}

func (s *server) signIn(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		return err
	}
	req.Email = strings.TrimSpace(req.Email)
	var v apperr.ValidationError
	if req.Email == "" {
		v.Add("email", "is required")
	}
	if req.Password == "" {
		v.Add("password", "is required")
	}
	if err := v.Err(); err != nil {
		return err
	}
	tokens, err := s.auth.Login(r.Context(), req.Email, req.Password)
	if err != nil {
		return err
	}
	user, err := s.reviewer(tokens.Access)
	if err != nil {
		s.revoke(r.Context(), tokens)
		return err
	}
	// Always a new ID: one planted in this browser before is worth nothing.
	s.sessions.end(s.sessionID(r))
	http.SetCookie(w, s.cookie(s.sessions.create(user.ID, req.Email, tokens)))
	slog.InfoContext(r.Context(), "reviewer signed in", "user", user.ID)
	httpx.WriteJSON(w, r, http.StatusOK, userResponse{ID: user.ID, Email: req.Email})
	return nil
}

func (s *server) whoami(w http.ResponseWriter, r *http.Request) error {
	sess := r.Context().Value(sessionKey{}).(*session)
	httpx.WriteJSON(w, r, http.StatusOK, userResponse{ID: sess.userID, Email: sess.email})
	return nil
}

func (s *server) signOut(w http.ResponseWriter, r *http.Request) error {
	if sess, ok := s.sessions.end(s.sessionID(r)); ok {
		sess.mu.Lock()
		tokens := sess.tokens
		sess.mu.Unlock()
		s.revoke(r.Context(), tokens)
	}
	s.forget(w)
	w.WriteHeader(http.StatusNoContent)
	return nil
}

// forget deletes the session cookie.
func (s *server) forget(w http.ResponseWriter) {
	c := s.cookie("")
	c.MaxAge = -1
	http.SetCookie(w, c)
}

// revoke tells auth that we're done with tokens. If it can't be told, they
// expire by themselves, and nobody else has them.
func (s *server) revoke(ctx context.Context, tokens Tokens) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	if err := s.auth.Logout(ctx, tokens); err != nil {
		slog.WarnContext(ctx, "revoke tokens", "err", err)
	}
}

// unattended is the header the app sends once nobody has touched it for a
// while. It goes on polling, but that doesn't keep the session alive: a screen
// left open signs itself out.
const unattended = "X-Unattended"

type (
	sessionKey struct{}
	tokenKey   struct{}
)

// signedIn is middleware that only lets a session's requests through, with
// the session and a fresh access token in their context.
func (s *server) signedIn(next http.Handler) http.Handler {
	return httpx.HandlerFunc(func(w http.ResponseWriter, r *http.Request) error {
		id := s.sessionID(r)
		sess, ok := s.sessions.get(id, r.Header.Get(unattended) == "")
		if !ok {
			return errSignedOut
		}
		token, err := s.accessToken(r.Context(), sess)
		if signedOut(err) {
			s.sessions.end(id)
			s.forget(w)
			return errSignedOut
		}
		if err != nil {
			return err
		}
		ctx := context.WithValue(r.Context(), sessionKey{}, sess)
		next.ServeHTTP(w, r.WithContext(context.WithValue(ctx, tokenKey{}, token)))
		return nil
	})
}
