package admin

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/nuroqzavitex/payments/internal/platform/apperr"
	"github.com/nuroqzavitex/payments/internal/platform/authn"
)

var (
	errSignedOut   = fmt.Errorf("%w: sign in first", apperr.ErrUnauthenticated)
	errNotReviewer = fmt.Errorf("%w: only a reviewer may sign in here", apperr.ErrForbidden)
)

// A session is someone signed in. Their tokens stay here, on the server: the
// browser only has the session's ID, which is worth nothing anywhere else.
type session struct {
	userID uuid.UUID
	email  string

	mu       sync.Mutex // guards tokens, and is held while they're refreshed
	tokens   Tokens
	signedIn time.Time
	lastUsed time.Time // guarded by Sessions.mu
}

// Sessions are everyone who's signed in. They're in memory: a restart signs
// everyone out, and with more than one replica, each would need its own users.
type Sessions struct {
	idle, max time.Duration
	now       func() time.Time

	mu   sync.Mutex
	byID map[[sha256.Size]byte]*session // by the ID's hash: a memory dump has no usable ID
}

// NewSessions returns Sessions that end after idle without a request, and
// after max in any case.
func NewSessions(idle, max time.Duration) *Sessions {
	return &Sessions{idle: idle, max: max, now: time.Now, byID: map[[sha256.Size]byte]*session{}}
}

// create starts a session, and returns its ID.
func (s *Sessions) create(userID uuid.UUID, email string, tokens Tokens) string {
	id := rand.Text()
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, old := range s.byID {
		if s.expired(old, now) {
			delete(s.byID, key)
		}
	}
	s.byID[sha256.Sum256([]byte(id))] = &session{
		userID: userID, email: email, tokens: tokens, signedIn: now, lastUsed: now,
	}
	return id
}

// get returns the session called id, unless it's over, and marks it as used
// if someone is there to use it.
func (s *Sessions) get(id string, attended bool) (*session, bool) {
	key, now := sha256.Sum256([]byte(id)), s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.byID[key]
	if !ok {
		return nil, false
	}
	if s.expired(sess, now) {
		delete(s.byID, key)
		return nil, false
	}
	if attended {
		sess.lastUsed = now
	}
	return sess, true
}

// end ends the session called id, and returns it, if there was one.
func (s *Sessions) end(id string) (*session, bool) {
	key := sha256.Sum256([]byte(id))
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.byID[key]
	delete(s.byID, key)
	return sess, ok
}

func (s *Sessions) expired(sess *session, now time.Time) bool {
	return now.Sub(sess.lastUsed) > s.idle || now.Sub(sess.signedIn) > s.max
}

// refreshBefore is how long before it expires an access token is replaced:
// longer than any request takes.
const refreshBefore = 30 * time.Second

// accessToken returns a token that's good for one request, and gets a new one
// first if it has to. Requests wait for each other here: a refresh token works
// once, and using it twice looks like theft, which ends the session.
func (s *server) accessToken(ctx context.Context, sess *session) (string, error) {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if s.sessions.now().Before(sess.tokens.Expires.Add(-refreshBefore)) {
		return sess.tokens.Access, nil
	}
	// The browser hanging up mustn't lose the new tokens on their way here.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	tokens, err := s.auth.Refresh(ctx, sess.tokens.Refresh)
	if err != nil {
		return "", err
	}
	// Roles are read again at every refresh: whoever lost theirs is out.
	if _, err := s.reviewer(tokens.Access); err != nil {
		s.revoke(ctx, tokens)
		return "", errSignedOut
	}
	sess.tokens = tokens
	return tokens.Access, nil
}

// reviewer returns who token was issued to, if they're a reviewer.
func (s *server) reviewer(token string) (authn.User, error) {
	user, err := s.verifier.Verify(token)
	if err != nil {
		return authn.User{}, err
	}
	if !slices.Contains(user.Roles, Role) {
		return authn.User{}, errNotReviewer
	}
	return user, nil
}

// signedOut reports whether err means the session can't go on, as opposed to
// auth being down for a while.
func signedOut(err error) bool { return errors.Is(err, apperr.ErrUnauthenticated) }
