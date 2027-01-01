import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { api, ApiError, pollEvery, type Details, type Signals, type Transfer, type User } from "./api";
import { useQueue } from "./Desk";
import { duration, money, timeLeft } from "./format";
import { errorText, Id, Problem, Stale, StateTag, Time, useNow } from "./ui";
import { explain, failureText, stepLabel } from "./words";

const engine = "risk engine";

export function TransferPage({ me }: { me: User }) {
  const { id = "" } = useParams();
  // The key starts each transfer afresh: a note for one never ends up on
  // another.
  return <TransferView key={id} id={id} me={me} />;
}

function TransferView({ id, me }: { id: string; me: User }) {
  const query = useQuery({
    queryKey: ["transfer", id],
    queryFn: () => api.transfer(id),
    refetchInterval: pollEvery,
  });
  if (query.isPending) return <p className="quiet pad">Loading…</p>;
  if (!query.data) {
    if (query.error instanceof ApiError && query.error.status === 404) {
      return <div className="nothing"><p>There's no transfer with this ID.</p></div>;
    }
    return <Problem error={query.error} retry={() => query.refetch()} />;
  }
  const t = query.data;
  const asked = t.decisions.find((d) => d.decided_by === engine);
  return (
    <article className="transfer">
      <div className="sheet">
        <Link to="/" className="back">Back to the queue</Link>
        <Stale error={query.error} since={query.dataUpdatedAt} />
        <Heading t={t} />
        {asked && asked.reasons.length > 0 && (
          <section>
            <h2>{asked.decision === "deny" ? "Why it was refused" : "Why it was held"}</h2>
            <ul className="reasons">
              {asked.reasons.map((r) => <li key={r}>{explain(r, asked.signals)}</li>)}
            </ul>
          </section>
        )}
        <Facts t={t} signals={asked?.signals} />
        <SenderHistory t={t} />
        <History t={t} me={me} />
      </div>
      <DecisionBar t={t} me={me} />
    </article>
  );
}

function Heading({ t }: { t: Details }) {
  const now = useNow();
  const left = t.review_by ? timeLeft(t.review_by, now) : undefined;
  return (
    <header className="heading">
      <h1>{money(t.amount, t.currency)}</h1>
      <p className="status">
        <StateTag state={t.state} />
        {left && (
          <span className={`left ${left.urgency}`}>
            {left.text === "Time's up" ? "Time's up: it's being returned" : `${left.text} left, then it's returned`}
          </span>
        )}
        {t.failure_reason && <span>{failureText(t.failure_reason)}</span>}
      </p>
    </header>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Facts({ t, signals }: { t: Details; signals?: Signals }) {
  return (
    <section>
      <h2>Details</h2>
      <dl className="facts">
        <Fact name="From wallet"><Id value={t.from} /></Fact>
        <Fact name="To wallet"><Id value={t.to} /></Fact>
        <Fact name="Sender"><Id value={t.user_id} /></Fact>
        <Fact name="Transfer"><Id value={t.id} /></Fact>
        <Fact name="Sent"><Time at={t.created_at} /></Fact>
        {signals && (
          <>
            {t.currency !== "USD" && <Fact name="In dollars">{money(signals.amount_usd_cents, "USD")}</Fact>}
            <Fact name="Paid this wallet before">{signals.paid_before ? "Yes" : "No"}</Fact>
            <Fact name="Receiving wallet's age">{duration(signals.receiver_age_seconds)}</Fact>
            <Fact name="Recently sent, with this one">
              {signals.recent ? money(signals.recent.amount_usd_cents, "USD") : "Unknown"}
            </Fact>
          </>
        )}
      </dl>
      {signals && <p className="quiet">As it was when the risk engine decided.</p>}
    </section>
  );
}

function SenderHistory({ t }: { t: Details }) {
  const same = t.sender_transfers.filter((o) => o.to === t.to).length;
  return (
    <section>
      <h2>The sender's other transfers</h2>
      {t.sender_transfers.length === 0 ? (
        <p>None. This is their first.</p>
      ) : (
        <>
          <div className="scroll">
            <table>
              <thead>
                <tr><th>Sent</th><th>To wallet</th><th>State</th><th className="num">Amount</th></tr>
              </thead>
              <tbody>{t.sender_transfers.map((o) => <OtherTransfer key={o.id} o={o} same={o.to === t.to} />)}</tbody>
            </table>
          </div>
          <p className="quiet">
            {t.sender_transfers.length === 10 ? "The latest ten. " : ""}
            {same === 0 ? "None went to this wallet." : `${same} went to this wallet.`}
          </p>
        </>
      )}
    </section>
  );
}

function OtherTransfer({ o, same }: { o: Transfer; same: boolean }) {
  return (
    <tr>
      <td><Link to={`/transfers/${o.id}`}><Time at={o.created_at} /></Link></td>
      <td><Id value={o.to} />{same && <span className="same"> same wallet</span>}</td>
      <td><StateTag state={o.state} /></td>
      <td className="num">{money(o.amount, o.currency)}</td>
    </tr>
  );
}

interface Event {
  at: string;
  title: ReactNode;
  detail?: string;
}

function events(t: Details, me: User): Event[] {
  const decided = t.decisions.some((d) => d.decided_by !== engine);
  const verbs = {
    allow: "The risk engine allowed it",
    review: "The risk engine asked for a review",
    deny: "The risk engine refused it",
    approve: "approved it",
    reject: "rejected it",
  };
  const list: Event[] = [{ at: t.created_at, title: "Sent" }];
  for (const d of t.decisions) {
    const title = d.decided_by === engine
      ? verbs[d.decision]
      : <>{d.decided_by === me.id ? "You" : <>Reviewer <Id value={d.decided_by} /></>} {verbs[d.decision]}</>;
    list.push({ at: d.created_at, title, detail: d.note });
  }
  for (const s of t.steps) {
    // A reviewer's decision is also recorded as a step: once is enough.
    if (s.step === "review" && decided) continue;
    list.push({ at: s.created_at, title: stepLabel(s.step, s.outcome), detail: s.detail && failureDetail(s.detail) });
  }
  return list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// A step's detail is a failure code, or a technical error: only codes have words.
const failureDetail = (s: string) => (/^[a-z_]+$/.test(s) ? failureText(s) : s);

function History({ t, me }: { t: Details; me: User }) {
  return (
    <section>
      <h2>What happened</h2>
      <ol className="history">
        {events(t, me).map((e, i) => (
          <li key={i}>
            <Time at={e.at} />
            <div>
              <p>{e.title}</p>
              {e.detail && <p className="note">{e.detail}</p>}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

const maxNote = 500;

function DecisionBar({ t, me }: { t: Details; me: User }) {
  const client = useQueryClient();
  const noteId = useId();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const decide = useMutation({
    mutationFn: (verdict: "approve" | "reject") => api.decide(t.id, verdict, note.trim()),
    // Decided or not, by us or by someone else, what we show is out of date.
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["transfer", t.id] }),
        client.invalidateQueries({ queryKey: ["reviews"] }),
      ]),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) client.setQueryData(["session"], null);
    },
  });
  const conflict = decide.error instanceof ApiError && decide.error.status === 409;

  if (decide.isSuccess || t.state !== "in_review") {
    if (decide.isSuccess) {
      const verdict = decide.variables === "approve" ? "Approved. The money is on its way." : "Rejected. The money goes back to the sender.";
      return <Done id={t.id} text={verdict} />;
    }
    return conflict ? <Done id={t.id} text="Someone else decided on this transfer first. Nothing was changed." /> : null;
  }
  // The transfer service refuses it too: it takes two people.
  if (t.user_id === me.id) {
    return (
      <section className="decide" aria-label="Decision">
        <p>You sent this transfer, so another reviewer has to decide on it.</p>
      </section>
    );
  }
  const submit = (verdict: "approve" | "reject") => {
    if (note.trim() === "") {
      setMissing(true);
      noteRef.current?.focus();
      return;
    }
    decide.mutate(verdict);
  };
  return (
    <section className="decide" aria-label="Decision">
      <label htmlFor={noteId}>Why? Your note stays on record.</label>
      <textarea id={noteId} ref={noteRef} rows={2} maxLength={maxNote} value={note} disabled={decide.isPending}
        aria-invalid={missing} aria-describedby={`${noteId}-error`}
        onChange={(e) => { setNote(e.target.value); setMissing(false); }} />
      <div className="actions">
        <p id={`${noteId}-error`} className="form-error" role="alert">
          {missing ? "Write a note first." : decide.isError && !conflict ? `Not decided yet. ${errorText(decide.error)}` : ""}
        </p>
        <button type="button" className="danger" disabled={decide.isPending} onClick={() => submit("reject")}>
          {decide.isPending && decide.variables === "reject" ? "Rejecting…" : "Reject"}
        </button>
        <button type="button" className="primary" disabled={decide.isPending} onClick={() => submit("approve")}>
          {decide.isPending && decide.variables === "approve" ? "Approving…" : `Approve ${money(t.amount, t.currency)}`}
        </button>
      </div>
    </section>
  );
}

/** Done says what was decided, and offers the next transfer in the queue. */
function Done({ id, text }: { id: string; text: string }) {
  const next = useQueue().data?.pages.flatMap((p) => p.reviews).find((r) => r.id !== id);
  const ref = useRef<HTMLElement>(null);
  // The button that had the focus is gone.
  useEffect(() => ref.current?.focus(), []);
  return (
    <section className="decide done" ref={ref} tabIndex={-1} aria-label="Decision">
      <p role="status">{text}</p>
      {next
        ? <Link className="button primary" to={`/transfers/${next.id}`}>Next: {money(next.amount, next.currency)}</Link>
        : <Link className="button" to="/">Back to the queue</Link>}
    </section>
  );
}
