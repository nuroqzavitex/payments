package transfer_test

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/nuroqzavitex/payments/internal/transfer"
	"github.com/nuroqzavitex/payments/internal/transfer/risk"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// getInternal sends a GET to store's review API, and decodes the answer.
func getInternal(t *testing.T, store *transfer.Store, url string, into any) int {
	t.Helper()
	mux := http.NewServeMux()
	transfer.NewHandler(store, func() {}).RegisterInternal(mux)
	rr := httptest.NewRecorder()
	mux.ServeHTTP(rr, httptest.NewRequest("GET", url, nil))
	if err := json.Unmarshal(rr.Body.Bytes(), into); err != nil {
		t.Fatalf("GET %s: %v in %s", url, err, rr.Body)
	}
	return rr.Code
}

// review creates a transfer, and runs its saga into review, for timeout.
func (s sagaTest) review(t *testing.T, timeout time.Duration) uuid.UUID {
	t.Helper()
	s.risk.decision = risk.Review
	s.store.ReviewTimeout = timeout
	id := s.create(t).ID
	if _, err := s.orch.RunOnce(t.Context()); err != nil {
		t.Fatalf("run: %v", err)
	}
	return id
}

// queue reads the whole review queue, limit reviews at a time.
func (s sagaTest) queue(t *testing.T, limit int) []uuid.UUID {
	t.Helper()
	var ids []uuid.UUID
	for cursor := ""; ; {
		page, err := s.store.Reviews(t.Context(), cursor, limit)
		if err != nil {
			t.Fatalf("reviews: %v", err)
		}
		for _, r := range page.Reviews {
			ids = append(ids, r.ID)
		}
		if page.NextCursor == "" || len(ids) > 100 {
			return ids
		}
		cursor = page.NextCursor
	}
}

func TestReviewQueue(t *testing.T) {
	t.Parallel()
	s := newSaga(t)
	if got := s.queue(t, 10); len(got) != 0 {
		t.Fatalf("queue = %v, want it empty", got)
	}
	// Created in one order, due in another. And one that isn't in review.
	later, soon, middle := s.review(t, 3*time.Hour), s.review(t, time.Hour), s.review(t, 2*time.Hour)
	s.risk.decision = risk.Allow
	s.finish(t, s.create(t).ID)

	want := []uuid.UUID{soon, middle, later}
	for _, limit := range []int{1, 2, 3, 10} {
		if got := s.queue(t, limit); !slices.Equal(got, want) {
			t.Errorf("queue, %d at a time = %v, want %v", limit, got, want)
		}
	}

	// Once it's decided, it's gone.
	tr, err := s.store.Get(t.Context(), middle)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.store.Review(t.Context(), tr, transfer.Verdict{Approve: true, Reviewer: "dana", Note: "ok"}); err != nil {
		t.Fatalf("review: %v", err)
	}
	if got, want := s.queue(t, 10), []uuid.UUID{soon, later}; !slices.Equal(got, want) {
		t.Errorf("queue after a verdict = %v, want %v", got, want)
	}
}

// TestReviewQueueTies checks that reviews that time out together are each
// listed once, wherever the page ends.
func TestReviewQueueTies(t *testing.T) {
	t.Parallel()
	s := newSaga(t)
	want := []uuid.UUID{s.review(t, time.Hour), s.review(t, time.Hour), s.review(t, time.Hour)}
	_, err := s.pool.Exec(t.Context(), "UPDATE transfers SET next_attempt_at = '2100-01-01T00:00:00.123456Z'")
	if err != nil {
		t.Fatal(err)
	}
	slices.SortFunc(want, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	if got := s.queue(t, 1); !slices.Equal(got, want) {
		t.Errorf("queue = %v, want %v", got, want)
	}
}

// TestReviewQueueNoDecision checks that held money is in the queue whatever
// happened to the decision that held it.
func TestReviewQueueNoDecision(t *testing.T) {
	t.Parallel()
	s := newSaga(t)
	id := s.review(t, time.Hour)
	if _, err := s.pool.Exec(t.Context(), "DELETE FROM risk_decisions"); err != nil {
		t.Fatal(err)
	}
	page, err := s.store.Reviews(t.Context(), "", 10)
	if err != nil || len(page.Reviews) != 1 || page.Reviews[0].ID != id {
		t.Fatalf("reviews = %+v, %v; want %s", page.Reviews, err, id)
	}
}

func TestReviewAPI(t *testing.T) {
	t.Parallel()
	s := newSaga(t)
	s.risk.reasons = []string{"large_amount", "new_recipient"}
	s.risk.signals = risk.Signals{Amount: 150_000, Recent: risk.Recent{Count: 1, Amount: 150_000}}
	// The first hold fails, so the transfer is screened twice.
	s.wallet.fail = map[string][]error{"hold": {status.Error(codes.Unavailable, "wallet unavailable")}}
	id := s.review(t, time.Hour)
	time.Sleep(10 * time.Millisecond)
	if _, err := s.orch.RunOnce(t.Context()); err != nil {
		t.Fatalf("run: %v", err)
	}
	tr, err := s.store.Get(t.Context(), id)
	if err != nil || tr.State != transfer.InReview {
		t.Fatalf("transfer is %s, %v; want in review", tr.State, err)
	}
	// The sender's other transfer, and a stranger's.
	other, _, err := s.store.Create(t.Context(), transfer.NewTransfer{
		UserID: tr.UserID, IdempotencyKey: uuid.NewString(),
		FromWalletID: tr.From, ToWalletID: uuid.New(), Amount: 700, Currency: "USD",
	})
	if err != nil {
		t.Fatal(err)
	}
	s.create(t)

	type decision struct {
		Decision  string          `json:"decision"`
		Reasons   []string        `json:"reasons"`
		DecidedBy string          `json:"decided_by"`
		Note      string          `json:"note"`
		Signals   json.RawMessage `json:"signals"`
	}
	var queue struct {
		Reviews []struct {
			ID       uuid.UUID `json:"id"`
			UserID   uuid.UUID `json:"user_id"`
			Amount   int64     `json:"amount"`
			ReviewBy time.Time `json:"review_by"`
			Reasons  []string  `json:"reasons"`
			Signals  struct {
				Amount int64 `json:"amount_usd_cents"`
			} `json:"signals"`
		} `json:"reviews"`
	}
	// Screened twice, and listed once.
	if code := getInternal(t, s.store, "/internal/reviews", &queue); code != http.StatusOK || len(queue.Reviews) != 1 {
		t.Fatalf("queue: %d, %+v; want one review", code, queue)
	}
	r := queue.Reviews[0]
	if r.ID != id || r.UserID != tr.UserID || r.Amount != 1500 || r.Signals.Amount != 150_000 ||
		!slices.Equal(r.Reasons, s.risk.reasons) {
		t.Errorf("review = %+v, want transfer %s, its sender, reasons and signals", r, id)
	}
	if left := time.Until(r.ReviewBy); left < 50*time.Minute || left > time.Hour {
		t.Errorf("%s left to review it, want about an hour", left)
	}

	type details struct {
		State     string     `json:"state"`
		UserID    uuid.UUID  `json:"user_id"`
		ReviewBy  *time.Time `json:"review_by"`
		Decisions []decision `json:"decisions"`
		Steps     []struct {
			Step    string `json:"step"`
			Outcome string `json:"outcome"`
		} `json:"steps"`
		SenderTransfers []struct {
			ID uuid.UUID `json:"id"`
		} `json:"sender_transfers"`
	}
	var d details
	url := "/internal/transfers/" + id.String()
	if code := getInternal(t, s.store, url, &d); code != http.StatusOK {
		t.Fatalf("details: %d, want 200", code)
	}
	if d.State != "in_review" || d.UserID != tr.UserID || d.ReviewBy == nil || len(d.Decisions) != 2 {
		t.Errorf("details = %+v, want it in review, with a deadline and two decisions", d)
	}
	if len(d.Steps) != 2 || d.Steps[0].Outcome != "failed" || d.Steps[1].Outcome != "succeeded" {
		t.Errorf("steps = %+v, want a failed hold, then one that worked", d.Steps)
	}
	if len(d.SenderTransfers) != 1 || d.SenderTransfers[0].ID != other.ID {
		t.Errorf("sender's transfers = %+v, want only %s", d.SenderTransfers, other.ID)
	}

	// Decided: no deadline any more, and the verdict has no signals.
	if _, err := s.store.Review(t.Context(), tr, transfer.Verdict{Reviewer: "dana", Note: "not hers"}); err != nil {
		t.Fatalf("review: %v", err)
	}
	d = details{}
	getInternal(t, s.store, url, &d)
	if d.ReviewBy != nil || len(d.Decisions) != 3 {
		t.Fatalf("details after the verdict = %+v, want three decisions, and no deadline", d)
	}
	if v := d.Decisions[2]; v.Decision != "reject" || v.DecidedBy != "dana" || v.Note != "not hers" ||
		v.Signals != nil || v.Reasons == nil {
		t.Errorf("verdict = %+v, want dana's, without signals", v)
	}

	var apiErr struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	for _, id := range []string{uuid.NewString(), "nope"} {
		if code := getInternal(t, s.store, "/internal/transfers/"+id, &apiErr); code != http.StatusNotFound {
			t.Errorf("transfer %s: %d %q, want 404", id, code, apiErr.Error.Message)
		}
	}
}

// TestReviewQueueValidation needs no database: a bad request never gets there.
func TestReviewQueueValidation(t *testing.T) {
	t.Parallel()
	store := transfer.NewStore(nil)
	encode := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
	tests := []struct{ name, query, field string }{
		{"limit too small", "limit=0", "limit"},
		{"limit too big", "limit=101", "limit"},
		{"limit not a number", "limit=ten", "limit"},
		{"cursor not base64", "cursor=!!!", "cursor"},
		{"cursor without an ID", "cursor=" + encode("1"), "cursor"},
		{"cursor without a time", "cursor=" + encode(":"+uuid.NewString()), "cursor"},
		{"cursor in another spelling", "cursor=" + encode("+1:"+uuid.NewString()), "cursor"},
		{"cursor past the end of time", "cursor=" + encode("9223372036854775807:"+uuid.NewString()), "cursor"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			var resp struct {
				Error struct {
					Fields map[string]string `json:"fields"`
				} `json:"error"`
			}
			code := getInternal(t, store, "/internal/reviews?"+tt.query, &resp)
			if f := resp.Error.Fields; code != http.StatusUnprocessableEntity || len(f) != 1 || f[tt.field] == "" {
				t.Errorf("%d, errors %v; want 422, about %s", code, f, tt.field)
			}
		})
	}
}
