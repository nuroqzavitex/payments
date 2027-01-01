import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, ApiError } from "./api";
import { ago, money } from "./format";
import { Id, Problem, Stale, Time, useNow } from "./ui";

function useReconciliation() {
  return useQuery({ queryKey: ["reconciliation"], queryFn: api.reconciliation, refetchInterval: 60_000 });
}

const never = (err: unknown) => err instanceof ApiError && err.status === 404;

const count = (n: number) => (n === 1 ? "1 discrepancy" : `${n} discrepancies`);

/** ReconciliationStatus is one line in the top bar: do the books balance? */
export function ReconciliationStatus() {
  const { data, error, isPending } = useReconciliation();
  const now = useNow();
  let tone = "neutral";
  let text = "Books: not checked yet";
  if (isPending) text = "Books: loading";
  else if (!data && !never(error)) [tone, text] = ["wait", "Books: unknown"];
  else if (data?.status === "failed") [tone, text] = ["bad", "Books: the last check failed"];
  else if (data && data.discrepancies.length > 0) [tone, text] = ["bad", `Books: ${count(data.discrepancies.length)}`];
  else if (data) [tone, text] = ["good", `Books balance, checked ${ago(data.finished_at, now)}`];
  return <Link to="/reconciliation" className={`books ${tone}`}>{text}</Link>;
}

export function ReconciliationPage() {
  const query = useReconciliation();
  const now = useNow();
  const { data } = query;
  return (
    <article className="transfer">
      <div className="sheet">
        <Link to="/" className="back">Back to the queue</Link>
        <header className="heading">
          <h1 className="words">{title(query.isPending, data)}</h1>
          {data && <p className="status"><span>Checked <Time at={data.finished_at} />, {ago(data.finished_at, now)}</span></p>}
        </header>
        {data && <Stale error={query.error} since={query.dataUpdatedAt} />}
        {!data && never(query.error) && <p>The wallet hasn't finished its first reconciliation. It runs on a schedule.</p>}
        {!data && query.error && !never(query.error) && <Problem error={query.error} retry={() => query.refetch()} />}
        {data?.status === "failed" && (
          <p>It stopped before it could tell whether the books balance{data.error ? `: ${data.error}` : "."}</p>
        )}
        {data?.status === "succeeded" && data.discrepancies.length === 0 && (
          <p>All {data.checks} checks of the ledger passed.</p>
        )}
        {data && data.discrepancies.length > 0 && (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Check</th><th>Where</th>
                  <th className="num">Expected</th><th className="num">Actual</th><th className="num">Off by</th>
                </tr>
              </thead>
              <tbody>
                {data.discrepancies.map((d, i) => (
                  <tr key={i}>
                    <td>{d.check}</td>
                    <td><Id value={d.ref} /></td>
                    <td className="num">{money(d.expected, d.currency)}</td>
                    <td className="num">{money(d.actual, d.currency)}</td>
                    <td className="num">{money(d.actual - d.expected, d.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </article>
  );
}

function title(loading: boolean, run?: { status: string; discrepancies: unknown[] }): string {
  if (loading) return "Checking the books";
  if (!run) return "Reconciliation";
  if (run.status === "failed") return "The last check failed";
  return run.discrepancies.length === 0 ? "The books balance" : count(run.discrepancies.length);
}
