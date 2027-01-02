-- name: CreateAccount :one
INSERT INTO accounts (kind, owner_id, name, currency, normal_balance)
VALUES ($1, $2, $3, $4, $5)
RETURNING *;

-- name: GetAccount :one
SELECT * FROM accounts
WHERE id = $1;

-- name: GetSystemAccount :one
SELECT * FROM accounts
WHERE kind = 'system' AND name = $1 AND currency = $2;

-- name: ListAccountsByOwner :many
SELECT * FROM accounts
WHERE owner_id = @owner_id::uuid
ORDER BY created_at;

-- name: GetAccountBalance :one
SELECT * FROM account_balances
WHERE account_id = $1;

-- name: LockAccount :one
-- Locks an account's row until the end of the transaction. Anyone else who
-- locks it waits until we commit or roll back.
SELECT id FROM accounts
WHERE id = $1
FOR UPDATE;

-- name: ListWallets :many
-- A customer's wallets, with their balances: one per currency, so a handful.
-- The balance is looked up wallet by wallet: joined, the view would first add
-- up every account there is.
SELECT a.id, a.currency, a.created_at, (
    SELECT b.balance FROM account_balances b WHERE b.account_id = a.id
)::bigint AS balance
FROM accounts a
WHERE a.kind = 'wallet' AND a.owner_id = @owner_id::uuid
ORDER BY a.created_at, a.id;
