BEGIN;

DROP INDEX transfers_user_id_created_at_idx;
ALTER TABLE risk_decisions DROP COLUMN signals;

COMMIT;
