import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { api, pollEvery, type Review, type User } from "./api";
import { isId, money, timeLeft } from "./format";
import { ReconciliationStatus } from "./Reconciliation";
import { Problem, Stale, useNow } from "./ui";
import { reasonLabel } from "./words";

/** useQueue is the review queue, the most urgent transfer first. */
export function useQueue() {
  return useInfiniteQuery({
    queryKey: ["reviews"],
    queryFn: ({ pageParam }) => api.reviews(pageParam),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor,
    refetchInterval: pollEvery,
  });
}

/** Desk is the whole screen: the queue on the left, the work on the right. On
 * a phone, it's one or the other. */
export function Desk({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const signOut = useMutation({ mutationFn: api.signOut, onSuccess: onSignOut });
  const atQueue = useLocation().pathname === "/";
  return (
    <div className={atQueue ? "desk at-queue" : "desk"}>
      <header className="bar">
        <Link to="/" className="brand">Review desk</Link>
        <ReconciliationStatus />
        <span className="who">{user.email}</span>
        <button type="button" className="plain" disabled={signOut.isPending} onClick={() => signOut.mutate()}>
          {signOut.isError ? "Sign out failed, try again" : "Sign out"}
        </button>
      </header>
      <Queue />
      <main className="work">{atQueue ? <Nothing /> : <Outlet />}</main>
    </div>
  );
}

function Queue() {
  const queue = useQueue();
  const now = useNow();
  const reviews = queue.data?.pages.flatMap((p) => p.reviews) ?? [];
  const count = `${reviews.length}${queue.hasNextPage ? "+" : ""}`;
  useEffect(() => {
    document.title = reviews.length > 0 ? `(${count}) Review desk` : "Review desk";
  }, [count, reviews.length]);
  return (
    <nav className="queue" aria-label="Review queue">
      <div className="queue-head">
        <h2>To review {queue.data && <span className="count">{count}</span>}</h2>
        <Find />
      </div>
      {queue.data && <Stale error={queue.error} since={queue.dataUpdatedAt} />}
      {queue.isPending && <p className="quiet pad">Loading…</p>}
      {queue.isError && !queue.data && <Problem error={queue.error} retry={() => queue.refetch()} />}
      {queue.data && reviews.length === 0 && <p className="quiet pad">Nothing is waiting for a review.</p>}
      <ol>
        {reviews.map((r) => <QueueItem key={r.id} review={r} now={now} />)}
      </ol>
      {queue.hasNextPage && (
        <button type="button" className="more" disabled={queue.isFetchingNextPage} onClick={() => queue.fetchNextPage()}>
          {queue.isFetchingNextPage ? "Loading…" : "Show more"}
        </button>
      )}
    </nav>
  );
}

function QueueItem({ review, now }: { review: Review; now: number }) {
  const left = timeLeft(review.review_by, now);
  return (
    <li>
      <NavLink to={`/transfers/${review.id}`}>
        <span className="amount">{money(review.amount, review.currency)}</span>
        <span className={`left ${left.urgency}`}>{left.text}</span>
        <span className="why">{review.reasons.map(reasonLabel).join(", ")}</span>
      </NavLink>
    </li>
  );
}

/** Find opens any transfer by its ID, like one from a customer's email. */
function Find() {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const id = text.trim();
    setBad(!isId(id));
    if (!isId(id)) return;
    setText("");
    navigate(`/transfers/${id.toLowerCase()}`);
  };
  return (
    <form className="find" role="search" onSubmit={submit}>
      <input type="search" aria-label="Open a transfer by ID" placeholder="Open a transfer by ID" value={text}
        aria-invalid={bad} spellCheck={false}
        onChange={(e) => { setText(e.target.value); setBad(false); }} />
      {bad && <p className="form-error" role="alert">That isn't a whole transfer ID.</p>}
    </form>
  );
}

function Nothing() {
  const queue = useQueue();
  const first = queue.data?.pages[0]?.reviews[0];
  return (
    <div className="nothing">
      {first ? (
        <>
          <p>The most urgent transfer is at the top of the queue.</p>
          <Link className="button primary" to={`/transfers/${first.id}`}>Start with {money(first.amount, first.currency)}</Link>
        </>
      ) : (
        queue.data && <p>The queue is empty. New transfers show up here by themselves.</p>
      )}
    </div>
  );
}
