// The admin service's API. It signs us in with a cookie that we can't read,
// so there are no tokens here.

export type State =
  | "pending"
  | "in_review"
  | "funds_held"
  | "completed"
  | "compensating"
  | "failed"
  | "reversed";

export interface User {
  id: string;
  email: string;
}

/** Amounts are in minor units, like cents. */
export interface Transfer {
  id: string;
  from: string;
  to: string;
  amount: number;
  currency: string;
  state: State;
  failure_reason?: string;
  created_at: string;
  updated_at: string;
}

/** What the risk engine knew when it decided. */
export interface Signals {
  amount_usd_cents: number;
  recent: { count: number; amount_usd_cents: number } | null; // null: unknown
  receiver_frozen: boolean;
  receiver_age_seconds: number;
  paid_before: boolean;
}

export interface Review extends Transfer {
  user_id: string;
  review_by: string;
  reasons: string[];
  signals?: Signals;
}

export interface ReviewPage {
  reviews: Review[];
  next_cursor?: string;
}

export interface Decision {
  decision: "allow" | "review" | "deny" | "approve" | "reject";
  reasons: string[];
  decided_by: string;
  note?: string;
  signals?: Signals;
  created_at: string;
}

export interface Step {
  step: string;
  outcome: string;
  detail?: string;
  created_at: string;
}

export interface Details extends Transfer {
  user_id: string;
  review_by?: string;
  decisions: Decision[];
  steps: Step[];
  sender_transfers: Transfer[];
}

export interface Discrepancy {
  check: string;
  ref: string;
  currency: string;
  expected: number;
  actual: number;
}

export interface Reconciliation {
  status: "succeeded" | "failed";
  finished_at: string;
  error?: string;
  checks: number;
  discrepancies: Discrepancy[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number, // 0: no answer at all
    readonly code: string,
    message: string,
    readonly fields: Record<string, string> = {},
    readonly requestId?: string,
  ) {
    super(message);
  }
}

// We go on polling when nobody is there, but tell the server, so that it
// doesn't keep the session alive for an empty chair.
const unattendedAfter = 60_000;
let lastInput = Date.now();
for (const event of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]) {
  window.addEventListener(event, () => (lastInput = Date.now()), { passive: true });
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (Date.now() - lastInput > unattendedAfter) headers["X-Unattended"] = "1";
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "offline", "The server didn't answer. Check your connection.");
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => undefined);
  if (!res.ok) {
    const e = json?.error;
    throw new ApiError(
      res.status,
      e?.code ?? "unknown",
      e?.message ?? `The server answered ${res.status}.`,
      e?.fields,
      e?.request_id,
    );
  }
  if (json === undefined) throw new ApiError(res.status, "unknown", "The server's answer made no sense.");
  return json as T;
}

/** How often we look for news, while the tab is visible. */
export const pollEvery = 10_000;

const id = encodeURIComponent;

export const api = {
  whoami: () => request<User>("GET", "/api/session"),
  signIn: (email: string, password: string) => request<User>("POST", "/api/session", { email, password }),
  signOut: () => request<void>("DELETE", "/api/session"),
  reviews: (cursor: string) => request<ReviewPage>("GET", `/api/reviews?limit=50&cursor=${id(cursor)}`),
  transfer: (transfer: string) => request<Details>("GET", `/api/transfers/${id(transfer)}`),
  decide: (transfer: string, verdict: "approve" | "reject", note: string) =>
    request<Transfer>("POST", `/api/transfers/${id(transfer)}/${verdict}`, { note }),
  reconciliation: () => request<Reconciliation>("GET", "/api/reconciliation"),
};
