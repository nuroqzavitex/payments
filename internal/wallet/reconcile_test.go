package wallet_test

import (
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nuroqzavitex/payments/internal/platform/postgres"
	"github.com/nuroqzavitex/payments/internal/wallet"
)

// TestReconcileFindsTampering bumps a deposit by ten dollars behind the
// triggers' back, as a hand-written fix might, and expects reconciliation to
// name the transaction. It all happens in a transaction that's rolled back,
// so no other test ever sees it.
func TestReconcileFindsTampering(t *testing.T) {
	t.Parallel()
	pool := newPool(t)
	svc := wallet.NewService(wallet.NewStore(pool))
	deposit, err := svc.Deposit(t.Context(), newWallet(t, svc, 0), usd(5000))
	if err != nil {
		t.Fatalf("deposit: %v", err)
	}
	tx, err := pool.BeginTx(t.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	store := wallet.NewStore(pool).WithTx(tx)
	if r, err := store.Reconcile(t.Context()); err != nil || len(r.Discrepancies) > 0 {
		t.Fatalf("before: Reconcile = %+v, %v; want no discrepancies", r, err)
	}

	// Replica mode is for replication tools: it fires no triggers, so nothing
	// checks this UPDATE. Only a superuser can switch it on.
	_, err = tx.Exec(t.Context(), "SET LOCAL session_replication_role = replica")
	if err == nil {
		_, err = tx.Exec(t.Context(), `UPDATE entries SET amount = amount + 1000
			WHERE transaction_id = $1 AND direction = 'credit'`, deposit.ID)
	}
	if err != nil {
		t.Fatal(err)
	}
	r, err := store.Reconcile(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, d := range r.Discrepancies {
		got = append(got, fmt.Sprintf("%s %s %s %d %d", d.Check, d.Ref, d.Currency, d.Expected, d.Actual))
	}
	want := []string{
		"trial_balance all entries USD 0 -1000",
		fmt.Sprintf("unbalanced_transaction %s USD 0 -1000", deposit.ID),
	}
	if !slices.Equal(got, want) {
		t.Errorf("Reconcile found\n%q\nwant\n%q", got, want)
	}
}

// TestLastReconciliation writes job runs the way the job runner does, in a
// table of its own: no test may see another's runs.
func TestLastReconciliation(t *testing.T) {
	t.Parallel()
	if testing.Short() {
		t.Skip("integration test")
	}
	pool, err := postgres.NewPool(t.Context(), postgresURL, 1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	exec := func(sql string) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	exec("CREATE TEMPORARY TABLE job_runs (LIKE public.job_runs INCLUDING ALL)")
	store := wallet.NewStore(pool)
	if _, err := store.LastReconciliation(t.Context()); !errors.Is(err, wallet.ErrNoReconciliation) {
		t.Fatalf("no runs: err = %v, want ErrNoReconciliation", err)
	}

	insert := `INSERT INTO job_runs (job, slot, status, summary, finished_at) VALUES `
	exec(insert + `('reconcile', '2026-01-01', 'succeeded', '{"checks": 5, "discrepancies":
		[{"check": "holds_account", "ref": "x", "currency": "USD", "expected": 1, "actual": 2}]}', now())`)
	run, err := store.LastReconciliation(t.Context())
	if err != nil || run.Status != "succeeded" || run.Checks != 5 || len(run.Discrepancies) != 1 {
		t.Errorf("after a run: %+v, %v; want one discrepancy", run, err)
	}
	// A failed run is the last one. One that's still running, and another
	// job's, are not.
	exec(insert + `('reconcile', '2026-01-02', 'failed', '{"error": "timeout"}', now()),
		('reconcile', '2026-01-03', 'running', NULL, NULL), ('other', '2026-01-04', 'succeeded', '{}', now())`)
	run, err = store.LastReconciliation(t.Context())
	if err != nil || run.Status != "failed" || run.Error != "timeout" || run.Discrepancies == nil {
		t.Errorf("after a failed run: %+v, %v; want its error", run, err)
	}
}
