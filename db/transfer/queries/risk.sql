-- name: InsertDecision :exec
INSERT INTO risk_decisions (transfer_id, decision, reasons, decided_by, note, signals)
VALUES (@transfer_id, @decision, coalesce(@reasons::text[], '{}'), @decided_by, @note, @signals);

-- name: PaidBefore :one
-- Has this user ever completed a transfer to this wallet?
SELECT EXISTS (
    SELECT 1 FROM transfers
    WHERE user_id = @user_id AND to_wallet_id = @to_wallet_id AND state = 'completed'
);

-- name: ListReviews :many
-- Transfers waiting for a reviewer, after a given place in the queue, with
-- the decision that sent them there. A hold that's retried is screened again,
-- so there can be more than one: the last one counts. A LEFT JOIN, so that held
-- money is never missing from the queue.
SELECT sqlc.embed(t), d.reasons, d.signals
FROM transfers t
LEFT JOIN LATERAL (
    SELECT reasons, signals FROM risk_decisions
    WHERE transfer_id = t.id AND decision = 'review'
    ORDER BY id DESC
    LIMIT 1
) d ON true
WHERE t.state = 'in_review'
  AND (t.next_attempt_at, t.id) > (@after_time::timestamptz, @after_id::uuid)
ORDER BY t.next_attempt_at, t.id
LIMIT @page_size;

-- name: ListDecisions :many
SELECT * FROM risk_decisions
WHERE transfer_id = $1
ORDER BY id;
