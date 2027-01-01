// What the services' codes mean, in a reviewer's words. An unknown code is
// shown as it is: a new risk rule mustn't break, or hide from, this page.
import type { Signals, State } from "./api";
import { duration, money } from "./format";

const plain = (code: string) => {
  const s = code.replaceAll("_", " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

const reasonLabels: Record<string, string> = {
  receiver_frozen: "Frozen wallet",
  velocity_count: "Many transfers",
  velocity_amount: "High daily total",
  velocity_unknown: "Activity unknown",
  large_amount: "Large amount",
  new_wallet: "New wallet",
  new_recipient: "First payment",
};

export const reasonLabel = (reason: string) => reasonLabels[reason] ?? plain(reason);

/** explain is a reason as a sentence, with the numbers behind it if we kept them. */
export function explain(reason: string, s?: Signals): string {
  const usd = (cents: number) => money(cents, "USD");
  switch (reason) {
    case "receiver_frozen":
      return "The receiving wallet is frozen.";
    case "velocity_count":
      return s?.recent
        ? `The sender made ${s.recent.count} transfers in a short time.`
        : "The sender made many transfers in a short time.";
    case "velocity_amount":
      return s?.recent
        ? `The sender has recently sent ${usd(s.recent.amount_usd_cents)} in total, above the limit.`
        : "The sender's recent transfers add up to more than the limit.";
    case "velocity_unknown":
      return "The sender's recent activity couldn't be checked.";
    case "large_amount":
      return s
        ? `${usd(s.amount_usd_cents)} is large enough to always need a review.`
        : "An amount this large always needs a review.";
    case "new_wallet":
      return s
        ? `The receiving wallet was only ${duration(s.receiver_age_seconds)} old.`
        : "The receiving wallet was only just opened.";
    case "new_recipient":
      return "The sender has never paid this wallet before.";
    default:
      return `${plain(reason)}.`;
  }
}

const states: Record<State, string> = {
  pending: "Just started",
  in_review: "Waiting for review",
  funds_held: "Paying out",
  completed: "Paid",
  compensating: "Returning the money",
  failed: "Refused",
  reversed: "Returned to sender",
};

export const stateLabel = (state: State) => states[state] ?? plain(state);

const failures: Record<string, string> = {
  risk_declined: "The risk engine refused it.",
  review_rejected: "A reviewer rejected it.",
  review_timed_out: "Nobody reviewed it in time.",
};

export const failureText = (reason: string) => failures[reason] ?? `${plain(reason)}.`;

const steps: Record<string, string> = {
  "hold succeeded": "Money held",
  "hold rejected": "Money couldn't be held",
  "review rejected": "Review timed out",
  "capture succeeded": "Receiver paid",
  "capture rejected": "Receiver couldn't be paid",
  "release succeeded": "Money returned to the sender",
};

export const stepLabel = (step: string, outcome: string) =>
  steps[`${step} ${outcome}`] ?? (outcome === "failed" ? `${plain(step)} failed, retrying` : `${plain(step)} ${outcome}`);
