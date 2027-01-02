import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, type Money, type Wallet } from "./api";
import { currencyName, digits, money, parseAmount } from "./format";
import { Copy, Field, Problem, Time, useTitle, useWallets } from "./ui";
import { entryLabel, errorText } from "./words";

export function WalletPage() {
  const { id } = useParams();
  const wallets = useWallets();
  const wallet = wallets.data?.find((w) => w.id === id);
  useTitle(wallet ? currencyName(wallet.currency) : "Wallet");
  if (wallets.isPending) return <p className="quiet">Loading…</p>;
  if (!wallets.data) return <Problem error={wallets.error} retry={() => wallets.refetch()} />;
  if (!wallet) return <p>You don't have this wallet. <Link to="/">See your wallets</Link></p>;
  return (
    <>
      <section>
        <h1 className="big"><span>{currencyName(wallet.currency)}</span> {money(wallet.balance)}</h1>
        <div className="actions">
          <Link to={`/send?from=${wallet.id}`} className="button primary">Send money</Link>
        </div>
      </section>
      <section>
        <h2>Get paid</h2>
        <p>Give this wallet ID to whoever pays you. It only takes {wallet.currency}:</p>
        <p className="share"><code>{wallet.id}</code> <Copy text={wallet.id} label="Copy" /></p>
      </section>
      <AddMoney key={wallet.id} wallet={wallet} />
      <Activity wallet={wallet} />
    </>
  );
}

function AddMoney({ wallet }: { wallet: Wallet }) {
  const client = useQueryClient();
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const [added, setAdded] = useState<Money>();
  // The same amount, tried again after an error, goes with the same key: if
  // the first try did arrive, the money isn't added twice.
  const [attempt, setAttempt] = useState<{ amount: number; key: string }>();
  const add = useMutation({
    mutationFn: ({ amount, key }: { amount: number; key: string }) =>
      api.deposit(wallet.id, { amount, currency: wallet.currency }, key),
    onSuccess: (_, { amount }) => {
      setText("");
      setAttempt(undefined);
      setAdded({ amount, currency: wallet.currency });
      return Promise.all([
        client.invalidateQueries({ queryKey: ["wallets"] }),
        client.invalidateQueries({ queryKey: ["entries", wallet.id] }),
      ]);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setAdded(undefined);
    const parsed = parseAmount(text, wallet.currency);
    setError("error" in parsed ? parsed.error : undefined);
    if ("error" in parsed) return;
    const next = attempt?.amount === parsed.amount ? attempt : { amount: parsed.amount, key: crypto.randomUUID() };
    setAttempt(next);
    add.mutate(next);
  };
  return (
    <section>
      <h2>Add money</h2>
      <form className="row" onSubmit={submit} noValidate>
        <Field label={`Amount in ${wallet.currency}`} inputMode={digits(wallet.currency) > 0 ? "decimal" : "numeric"}
          autoComplete="off" value={text} error={error ?? (add.isError ? errorText(add.error) : undefined)}
          hint="Deposits are simulated for now: nothing is charged."
          onChange={(e) => { setText(e.target.value); setError(undefined); add.reset(); }} />
        <button type="submit" disabled={add.isPending}>{add.isPending ? "Adding…" : "Add"}</button>
      </form>
      <p role="status" className="good-news">{added && `${money(added)} added.`}</p>
    </section>
  );
}

function Activity({ wallet }: { wallet: Wallet }) {
  const entries = useInfiniteQuery({
    queryKey: ["entries", wallet.id],
    queryFn: ({ pageParam }) => api.entries(wallet.id, pageParam),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor,
    refetchInterval: 15_000,
  });
  const list = entries.data?.pages.flatMap((p) => p.entries) ?? [];
  return (
    <section>
      <h2>History</h2>
      {entries.isError && !entries.data && <Problem error={entries.error} retry={() => entries.refetch()} />}
      {entries.data && list.length === 0 && <p className="quiet">Nothing yet. Add money, or get paid, and it shows up here.</p>}
      <ul className="lines">
        {list.map((e) => (
          <li key={e.id}>
            <div>
              <span>{entryLabel(e)}</span>
              <span className={e.direction === "credit" ? "num in" : "num"}>
                {e.direction === "credit" ? "+" : "−"}{money(e.amount)}
              </span>
              <span className="quiet"><Time at={e.created_at} /></span>
            </div>
          </li>
        ))}
      </ul>
      {entries.hasNextPage && (
        <button type="button" disabled={entries.isFetchingNextPage} onClick={() => entries.fetchNextPage()}>Show more</button>
      )}
    </section>
  );
}
