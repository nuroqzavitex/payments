package transfer_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/nuroqzavitex/payments/internal/platform/postgres"
	"github.com/nuroqzavitex/payments/internal/transfer"
)

// newAPI serves the transfer API on the package's database. Nothing runs
// the sagas: we only look at what the API answers.
func newAPI(t *testing.T) http.Handler {
	t.Helper()
	if testing.Short() {
		t.Skip("integration test")
	}
	pool, err := postgres.NewPool(t.Context(), postgresURL, 4)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	mux := http.NewServeMux()
	transfer.NewHandler(transfer.NewStore(pool), func() {}).Register(mux)
	return mux
}

// body is a transfer request.
func body(from, to string, amount int64, currency string) string {
	return fmt.Sprintf(`{"from": %q, "to": %q, "amount": %d, "currency": %q}`, from, to, amount, currency)
}

func TestCreateValidation(t *testing.T) {
	t.Parallel()
	api := newAPI(t)
	from, to := uuid.NewString(), uuid.NewString()

	// One valid request, then every way to get one wrong, one at a time.
	tests := []struct {
		name  string
		body  string
		field string // the one field that's wrong: none for a valid request
	}{
		{"valid", body(from, to, 1500, "USD"), ""},
		{"from is not an ID", body("alice", to, 1500, "USD"), "from"},
		{"to is not an ID", body(from, "bob", 1500, "USD"), "to"},
		{"to is from", body(from, from, 1500, "USD"), "to"},
		{"zero amount", body(from, to, 0, "USD"), "amount"},
		{"negative amount", body(from, to, -1500, "USD"), "amount"},
		{"over a million dollars", body(from, to, 100_000_001, "USD"), "amount"},
		{"lowercase currency", body(from, to, 1500, "usd"), "currency"},
		{"no currency", body(from, to, 1500, ""), "currency"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			req := httptest.NewRequest("POST", "/v1/transfers", strings.NewReader(tt.body))
			req.Header.Set("Idempotency-Key", uuid.NewString())
			rr := httptest.NewRecorder()
			api.ServeHTTP(rr, req)

			want := http.StatusAccepted
			if tt.field != "" {
				want = http.StatusUnprocessableEntity
			}
			if rr.Code != want {
				t.Fatalf("status = %d, want %d: %s", rr.Code, want, rr.Body)
			}
			var resp struct {
				Error struct {
					Fields map[string]string `json:"fields"`
				} `json:"error"`
			}
			json.Unmarshal(rr.Body.Bytes(), &resp)
			if f := resp.Error.Fields; tt.field != "" && (len(f) != 1 || f[tt.field] == "") {
				t.Errorf("errors %v, want one, about %s", f, tt.field)
			}
		})
	}
}

// TestList pages through a user's transfers: newest first, each one once, and
// nobody else's, even when several were created at the same moment.
func TestList(t *testing.T) {
	t.Parallel()
	if testing.Short() {
		t.Skip("integration test")
	}
	pool, err := postgres.NewPool(t.Context(), postgresURL, 4)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	store := transfer.NewStore(pool)
	alice, bob := uuid.New(), uuid.New()
	create := func(user uuid.UUID) uuid.UUID {
		tr, _, err := store.Create(t.Context(), transfer.NewTransfer{UserID: user, IdempotencyKey: uuid.NewString(),
			FromWalletID: uuid.New(), ToWalletID: uuid.New(), Amount: 1500, Currency: "USD"})
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		return tr.ID
	}
	want := []uuid.UUID{create(alice), create(alice), create(alice), create(alice), create(alice)}
	create(bob)
	if _, err := pool.Exec(t.Context(), `UPDATE transfers SET created_at = date_trunc('day', created_at)
		WHERE id = ANY($1)`, want[:3]); err != nil {
		t.Fatal(err)
	}
	slices.SortFunc(want[:3], func(a, b uuid.UUID) int { return bytes.Compare(a[:], b[:]) })
	slices.Reverse(want)

	var got []uuid.UUID
	pages, cursor := 0, ""
	for pages < 9 {
		page, err := store.List(t.Context(), alice, cursor, 2)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		for _, tr := range page.Transfers {
			got = append(got, tr.ID)
		}
		pages++
		if cursor = page.NextCursor; cursor == "" {
			break
		}
	}
	if !slices.Equal(got, want) || pages != 3 {
		t.Errorf("got %v in %d pages, want %v in 3", got, pages, want)
	}
	for _, q := range []string{"limit=0", "limit=101", "limit=x", "cursor=nope"} {
		rr := httptest.NewRecorder()
		newAPI(t).ServeHTTP(rr, httptest.NewRequest("GET", "/v1/transfers?"+q, nil))
		if rr.Code < 400 || rr.Code > 499 {
			t.Errorf("?%s: status %d, want a client error", q, rr.Code)
		}
	}
}
