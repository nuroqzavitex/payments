import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { api, type State } from "./api";
import { when } from "./format";
import { errorText, stateLabel } from "./words";

export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · Payments`;
  }, [title]);
}

export function useWallets() {
  return useQuery({ queryKey: ["wallets"], queryFn: api.wallets, refetchInterval: 15_000 });
}

export function Time({ at }: { at: string }) {
  return <time dateTime={at}>{when(at)}</time>;
}

const tones: Record<State, string> = {
  pending: "neutral",
  in_review: "wait",
  funds_held: "neutral",
  completed: "good",
  compensating: "wait",
  failed: "bad",
  reversed: "bad",
};

export function StateTag({ state }: { state: State }) {
  return <span className={`tag ${tones[state] ?? "neutral"}`}>{stateLabel(state)}</span>;
}

export function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="problem" role="alert">
      <p>{errorText(error)}</p>
      {retry && <button type="button" onClick={retry}>Try again</button>}
    </div>
  );
}

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: ReactNode;
  error?: string;
}

/** Field is an input with its label, a hint, and what's wrong with it. */
export function Field({ label, hint, error, ...input }: FieldProps) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-invalid={error ? true : undefined} aria-describedby={`${id}-more`} {...input} />
      <p id={`${id}-more`} className={error ? "error" : "quiet"}>{error ?? hint}</p>
    </div>
  );
}

export function Copy({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {});
  return <button type="button" onClick={copy}>{copied ? "Copied" : label}</button>;
}
