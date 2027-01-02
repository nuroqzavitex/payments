import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Link, useParams } from "react-router";
import { api, type State, type Transfer } from "./api";
import { ApiError } from "./http";
import { currencyName, money } from "./format";
import { Problem, Time, useTitle, useWallets } from "./ui";
import { explain, isFinal, stateLabel } from "./words";

export function TransferPage() {
  const { id = "" } = useParams();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["transfer", id],
    queryFn: () => api.transfer(id),
    // Most arrive within seconds: look often at first, then now and then.
    refetchInterval: (q) => {
      const t = q.state.data;
      if (!t || isFinal(t.state)) return false;
      if (t.state === "in_review") return 15_000;
      return Date.now() - Date.parse(t.created_at) < 15_000 ? 1_000 : 5_000;
    },
  });
  const t = query.data;
  useTitle(t ? `${money(t)}, ${stateLabel(t.state).toLowerCase()}` : "Payment");
  // Every move of the transfer can be a move of the balance.
  const state = t?.state;
  useEffect(() => {
    if (!state) return;
    client.invalidateQueries({ queryKey: ["wallets"] });
    client.invalidateQueries({ queryKey: ["transfers"] });
    client.invalidateQueries({ queryKey: ["entries"] });
  }, [client, state]);

  if (query.isPending) return <p className="quiet">Loading…</p>;
  if (!t) {
    if (query.error instanceof ApiError && query.error.status === 404) {
      return <p>You haven't sent a payment with this ID. <Link to="/">See your payments</Link></p>;
    }
    return <Problem error={query.error} retry={() => query.refetch()} />;
  }
  return (
    <section>
      <h1 className="big"><span role="status">{stateLabel(t.state)}</span> {money(t)}</h1>
      <Track state={t.state} />
      <p>{explain(t)}</p>
      {query.isError && <p className="stale" role="status">We can't refresh this right now. It may have moved on.</p>}
      <Facts t={t} />
      <div className="actions">
        {isFinal(t.state) && <Link to={`/send?from=${t.from}`} className="button primary">Send another</Link>}
        <Link to="/" className="button">Your wallets</Link>
      </div>
    </section>
  );
}

// How far along the three stops each state is, and whether it turned back.
const progress: Record<State, { reached: number; back?: boolean }> = {
  pending: { reached: 1 },
  in_review: { reached: 2 },
  funds_held: { reached: 2 },
  completed: { reached: 3 },
  compensating: { reached: 2, back: true },
  failed: { reached: 1, back: true },
  reversed: { reached: 2, back: true },
};

/** Track shows how far the money got. */
function Track({ state }: { state: State }) {
  const { reached, back } = progress[state] ?? { reached: 1 };
  return (
    <ol className={back ? "track back" : "track"} aria-hidden="true">
      {["Ordered", "Set aside", "Delivered"].map((stop, i) => (
        <li key={stop} className={i < reached ? "reached" : undefined}>{stop}</li>
      ))}
    </ol>
  );
}

function Facts({ t }: { t: Transfer }) {
  const own = useWallets().data?.find((w) => w.id === t.to);
  return (
    <dl>
      <div><dt>To</dt><dd>{own && `Your ${currencyName(own.currency)} wallet, `}<code>{t.to}</code></dd></div>
      <div><dt>From</dt><dd>Your {currencyName(t.currency)} wallet</dd></div>
      <div><dt>Sent</dt><dd><Time at={t.created_at} /></dd></div>
      <div><dt>Payment ID</dt><dd><code>{t.id}</code></dd></div>
    </dl>
  );
}
