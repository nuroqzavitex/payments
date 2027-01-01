BEGIN;

-- What the risk engine knew when it decided, next to what it decided: the
-- limits change, and velocity counters expire, so nobody can work it out
-- later. NULL for a reviewer's verdict, and for decisions older than this.
ALTER TABLE risk_decisions ADD COLUMN signals jsonb;

-- A user's latest transfers, for whoever reviews the next one.
CREATE INDEX transfers_user_id_created_at_idx ON transfers (user_id, created_at DESC);

COMMIT;
