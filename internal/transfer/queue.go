package transfer

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nuroqzavitex/payments/internal/platform/apperr"
	"github.com/nuroqzavitex/payments/internal/transfer/transferdb"
)

// How many reviews a page holds, and how many of the sender's other transfers
// a reviewer sees.
const (
	DefaultPageSize = 20
	MaxPageSize     = 100
	senderHistory   = 10
)

// A Review is a transfer that waits for a reviewer, and why.
type Review struct {
	Transfer
	UserID   uuid.UUID       `json:"user_id"`   // the sender
	ReviewBy time.Time       `json:"review_by"` // then it's rejected
	Reasons  []string        `json:"reasons"`
	Signals  json.RawMessage `json:"signals,omitempty"` // as they were when the risk engine decided
}

// ReviewPage is one page of the review queue, the most urgent first.
// NextCursor fetches the page after it, and is empty on the last page.
type ReviewPage struct {
	Reviews    []Review `json:"reviews"`
	NextCursor string   `json:"next_cursor,omitempty"`
}

// Reviews returns a page of the review queue. An empty cursor starts with the
// transfer that times out first.
func (s *Store) Reviews(ctx context.Context, cursor string, limit int) (ReviewPage, error) {
	var v apperr.ValidationError
	if limit < 1 || limit > MaxPageSize {
		v.Add("limit", fmt.Sprintf("must be between 1 and %d", MaxPageSize))
	}
	after, afterID, err := decodeCursor(cursor)
	if err != nil {
		v.Add("cursor", "invalid cursor")
	}
	if err := v.Err(); err != nil {
		return ReviewPage{}, err
	}
	// One more than the page holds: if it comes back, there's another page.
	rows, err := s.q.ListReviews(ctx, transferdb.ListReviewsParams{
		AfterTime: after,
		AfterID:   afterID,
		PageSize:  int32(limit + 1),
	})
	if err != nil {
		return ReviewPage{}, fmt.Errorf("list reviews: %w", err)
	}
	page := ReviewPage{Reviews: make([]Review, 0, limit)}
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1].Transfer
		page.NextCursor = encodeCursor(last.NextAttemptAt, last.ID)
	}
	for _, r := range rows {
		page.Reviews = append(page.Reviews, Review{
			Transfer: fromRow(r.Transfer),
			UserID:   r.Transfer.UserID,
			ReviewBy: r.Transfer.NextAttemptAt,
			Reasons:  append([]string{}, r.Reasons...), // never null
			Signals:  r.Signals,
		})
	}
	return page, nil
}

// A cursor is the last review's place in the queue: when it times out, and
// its ID, for reviews that time out together. It's encoded so it's opaque:
// clients pass it back, but never build one.
func encodeCursor(t time.Time, id uuid.UUID) string {
	return base64.RawURLEncoding.EncodeToString(fmt.Appendf(nil, "%d:%s", t.UnixMicro(), id))
}

func decodeCursor(cursor string) (time.Time, uuid.UUID, error) {
	if cursor == "" {
		return time.Time{}, uuid.Nil, nil // the first page
	}
	errInvalid := errors.New("invalid cursor")
	b, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return time.Time{}, uuid.Nil, errInvalid
	}
	micros, rest, _ := strings.Cut(string(b), ":")
	n, err := strconv.ParseInt(micros, 10, 64)
	if err != nil {
		return time.Time{}, uuid.Nil, errInvalid
	}
	id, err := uuid.Parse(rest)
	// Only the one cursor we'd write for this place in the queue, and no time
	// so far away that Postgres has no name for it.
	t := time.UnixMicro(n)
	if err != nil || encodeCursor(t, id) != cursor || t.Year() < 1 || t.Year() > 9999 {
		return time.Time{}, uuid.Nil, errInvalid
	}
	return t, id, nil
}

// Details are everything a reviewer needs to decide on a transfer, or to see
// how an earlier one was decided.
type Details struct {
	Transfer
	UserID    uuid.UUID        `json:"user_id"`             // the sender
	ReviewBy  *time.Time       `json:"review_by,omitempty"` // while it's in review
	Decisions []DecisionRecord `json:"decisions"`           // the engine's, and the reviewers', oldest first
	Steps     []StepRecord     `json:"steps"`               // every try of every step, oldest first
	// The sender's other transfers, newest first: what's normal for them.
	SenderTransfers []Transfer `json:"sender_transfers"`
}

// A DecisionRecord is one decision on a transfer.
type DecisionRecord struct {
	Decision  string          `json:"decision"`
	Reasons   []string        `json:"reasons"`
	DecidedBy string          `json:"decided_by"` // the risk engine, or a reviewer's ID
	Note      string          `json:"note,omitempty"`
	Signals   json.RawMessage `json:"signals,omitempty"`
	CreatedAt time.Time       `json:"created_at"`
}

// A StepRecord is one try of a saga step.
type StepRecord struct {
	Step      string    `json:"step"`
	Outcome   string    `json:"outcome"`
	Detail    string    `json:"detail,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

// snapshot is a read-only transaction that sees the database as it was when
// it began: a transfer's state always matches its history.
var snapshot = pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}

// Details returns the transfer with the given ID, with its history, and its
// sender's.
func (s *Store) Details(ctx context.Context, id uuid.UUID) (Details, error) {
	var d Details
	err := pgx.BeginTxFunc(ctx, s.pool, snapshot, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		row, err := q.GetTransfer(ctx, id)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrTransferNotFound
		}
		if err != nil {
			return err
		}
		decisions, err := q.ListDecisions(ctx, id)
		if err != nil {
			return err
		}
		steps, err := q.ListSteps(ctx, id)
		if err != nil {
			return err
		}
		others, err := q.ListUserTransfers(ctx, transferdb.ListUserTransfersParams{
			UserID:   row.UserID,
			ExceptID: id,
			PageSize: senderHistory,
		})
		if err != nil {
			return err
		}
		d = toDetails(row, decisions, steps, others)
		return nil
	})
	if errors.Is(err, ErrTransferNotFound) {
		return Details{}, ErrTransferNotFound
	}
	if err != nil {
		return Details{}, fmt.Errorf("details of transfer %s: %w", id, err)
	}
	return d, nil
}

func toDetails(
	row transferdb.Transfer, decisions []transferdb.RiskDecision,
	steps []transferdb.TransferStep, others []transferdb.Transfer,
) Details {
	d := Details{
		Transfer:        fromRow(row),
		UserID:          row.UserID,
		Decisions:       make([]DecisionRecord, len(decisions)),
		Steps:           make([]StepRecord, len(steps)),
		SenderTransfers: make([]Transfer, len(others)),
	}
	if d.State == InReview {
		d.ReviewBy = &row.NextAttemptAt
	}
	for i, r := range decisions {
		d.Decisions[i] = DecisionRecord{
			Decision: r.Decision, Reasons: r.Reasons, DecidedBy: r.DecidedBy,
			Note: r.Note, Signals: r.Signals, CreatedAt: r.CreatedAt,
		}
	}
	for i, r := range steps {
		d.Steps[i] = StepRecord{Step: r.Step, Outcome: r.Outcome, Detail: r.Detail, CreatedAt: r.CreatedAt}
	}
	for i, r := range others {
		d.SenderTransfers[i] = fromRow(r)
	}
	return d
}
