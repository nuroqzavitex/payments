// What the API's codes mean to a customer.
import type { Entry, State, Transfer } from "./api";
import { ApiError } from "./http";

export const isFinal = (s: State) => s === "completed" || s === "failed" || s === "reversed";

const labels: Record<State, string> = {
  pending: "Sending",
  in_review: "Being checked",
  funds_held: "Sending",
  completed: "Delivered",
  compensating: "Being returned",
  failed: "Not sent",
  reversed: "Returned",
};
export const stateLabel = (s: State) => labels[s] ?? s;

const reasons: Record<string, string> = {
  insufficient_funds: "There wasn't enough money in the wallet.",
  currency_mismatch: "The receiving wallet holds another currency.",
  wallet_not_found: "There's no wallet with that ID.",
  wallet_frozen: "One of the two wallets can't be used right now.",
  // Our risk rules stay ours: we don't say which one it was.
  risk_declined: "We couldn't approve this payment.",
  review_rejected: "We checked this payment, and couldn't approve it.",
  review_timed_out: "We couldn't finish checking this payment in time.",
};

/** explain says where a transfer is, and where the money is. */
export function explain(t: Transfer): string {
  const why = t.failure_reason ? `${reasons[t.failure_reason] ?? "Something went wrong on our side."} ` : "";
  switch (t.state) {
    case "pending":
    case "funds_held":
      return "This usually takes a few seconds. You can leave this page.";
    case "in_review":
      return "We're checking this payment, which can take up to a day. The money is set aside until then. If we can't approve it, you get it back.";
    case "completed":
      return "The money is in their wallet.";
    case "compensating":
      return `${why}The money is on its way back to your wallet.`;
    case "failed":
      return `${why}No money left your wallet.`;
    case "reversed":
      return `${why}The money is back in your wallet.`;
    default:
      return "";
  }
}

/** entryLabel is what a line of a wallet's history was. */
export function entryLabel(e: Entry): string {
  switch (e.description) {
    case "deposit":
      return "Added";
    case "hold released":
      return "Returned";
    case "fx conversion":
      return "Converted";
    default:
      return e.direction === "credit" ? "Received" : "Sent";
  }
}

export function errorText(err: unknown): string {
  if (!(err instanceof ApiError)) return "Something went wrong on this page. Reload it, and try again.";
  if (err.status === 0) return "We can't reach the server. Check your connection, and try again.";
  if (err.status === 429) return "That's a lot of requests. Wait a minute, and try again.";
  if (err.status >= 500) return "Something went wrong on our side. Try again in a moment.";
  const fields = Object.entries(err.fields).map(([field, problem]) => `The ${field} ${problem}.`);
  return reasons[err.code] ?? (fields.length > 0 ? fields.join(" ") : `${err.message}.`);
}
