import { useEffect, useState } from "react";
import { ApiError, type State } from "./api";
import { shortId, when, whenExactly } from "./format";
import { stateLabel } from "./words";

/** useNow is the current time, updated every few seconds. */
export function useNow(every = 5_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

export function Time({ at }: { at: string }) {
  return (
    <time dateTime={at} title={whenExactly(at)}>
      {when(at)}
    </time>
  );
}

/** Id shows the start of an ID, and copies all of it. */
export function Id({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => navigator.clipboard?.writeText(value).then(() => setCopied(true), () => {});
  return (
    <button type="button" className="id" title={value} aria-label={`Copy ID ${value}`} onClick={copy}>
      {copied ? "Copied" : shortId(value)}
    </button>
  );
}

const tones: Record<State, string> = {
  pending: "neutral",
  in_review: "wait",
  funds_held: "neutral",
  completed: "good",
  compensating: "neutral",
  failed: "bad",
  reversed: "bad",
};

export function StateTag({ state }: { state: State }) {
  return <span className={`tag ${tones[state] ?? "neutral"}`}>{stateLabel(state)}</span>;
}

export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return "Something went wrong on this page.";
  if (error.status < 500) return error.message;
  return "The service behind this page isn't answering.";
}

/** Problem says what went wrong, and offers another try. */
export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="problem" role="alert">
      <p>{errorText(error)}</p>
      {error instanceof ApiError && error.status >= 500 && error.requestId && (
        <p className="quiet">Request {error.requestId}</p>
      )}
      {retry && (
        <button type="button" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Stale warns that what's on screen is from a while ago: refreshing fails. */
export function Stale({ error, since }: { error: unknown; since: number }) {
  if (!error) return null;
  return (
    <p className="stale" role="status">
      Can't refresh. This is from {when(new Date(since).toISOString())}.
    </p>
  );
}
