import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, type Wallet } from "./api";
import { currencyName, money, shortId } from "./format";
import { Problem, StateTag, Time, useTitle, useWallets } from "./ui";
import { errorText, isFinal } from "./words";

/** The currencies we have a settlement account for. */
const currencies = ["USD", "EUR", "GBP", "JPY"];

export function Home() {
  useTitle("Wallets");
  const wallets = useWallets();
  if (wallets.isPending) return <p className="quiet">Loading…</p>;
  if (!wallets.data) return <Problem error={wallets.error} retry={() => wallets.refetch()} />;
  const list = wallets.data;
  if (list.length === 0) {
    return (
      <section>
        <h1>Open your first wallet</h1>
        <p>A wallet holds money in one currency. You can open one for each.</p>
        <OpenWallet held={list} />
      </section>
    );
  }
  return (
    <>
      <section>
        <h1>Your wallets</h1>
        {wallets.isError && <p className="stale" role="status">We can't refresh this right now. Balances may be out of date.</p>}
        <ul className="wallets">
          {list.map((w) => (
            <li key={w.id}>
              <Link to={`/wallets/${w.id}`}>
                <span>{currencyName(w.currency)}</span>
                <span className="balance">{money(w.balance)}</span>
              </Link>
            </li>
          ))}
        </ul>
        <div className="actions">
          <Link to="/send" className="button primary">Send money</Link>
        </div>
      </section>
      <Sent />
      {list.length < currencies.length && (
        <section>
          <h2>Open another wallet</h2>
          <OpenWallet held={list} />
        </section>
      )}
    </>
  );
}

function OpenWallet({ held }: { held: Wallet[] }) {
  const client = useQueryClient();
  const open = useMutation({
    mutationFn: api.openWallet,
    // After an error too: it may have been opened in another tab.
    onSettled: () => client.invalidateQueries({ queryKey: ["wallets"] }),
  });
  const left = currencies.filter((c) => !held.some((w) => w.currency === c));
  return (
    <>
      <div className="actions">
        {left.map((c) => (
          <button key={c} type="button" disabled={open.isPending} onClick={() => open.mutate(c)}>{currencyName(c)}</button>
        ))}
      </div>
      {open.isError && <p className="error" role="alert">{errorText(open.error)}</p>}
    </>
  );
}

export function useSent() {
  return useInfiniteQuery({
    queryKey: ["transfers"],
    queryFn: ({ pageParam }) => api.transfers(pageParam),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor,
    // Only while something is on its way.
    refetchInterval: (q) =>
      q.state.data?.pages.some((p) => p.transfers.some((t) => !isFinal(t.state))) ? 5_000 : false,
  });
}

function Sent() {
  const sent = useSent();
  const list = sent.data?.pages.flatMap((p) => p.transfers) ?? [];
  return (
    <section>
      <h2>Payments you sent</h2>
      {sent.isError && !sent.data && <Problem error={sent.error} retry={() => sent.refetch()} />}
      {sent.data && list.length === 0 && <p className="quiet">None yet.</p>}
      <ul className="lines">
        {list.map((t) => (
          <li key={t.id}>
            <Link to={`/transfers/${t.id}`}>
              <span>To {shortId(t.to)}</span>
              <span className="num">{money(t)}</span>
              <span className="quiet"><Time at={t.created_at} /></span>
              <StateTag state={t.state} />
            </Link>
          </li>
        ))}
      </ul>
      {sent.hasNextPage && (
        <button type="button" disabled={sent.isFetchingNextPage} onClick={() => sent.fetchNextPage()}>Show more</button>
      )}
    </section>
  );
}
