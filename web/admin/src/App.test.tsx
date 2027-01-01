import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, type Details, type Reconciliation, type Review } from "./api";
import { App } from "./App";

const me = { id: "aaaaaaaa-0000-4000-8000-000000000001", email: "dana@example.com" };
const sender = "bbbbbbbb-0000-4000-8000-000000000002";
const first = "11111111-0000-4000-8000-000000000011";
const second = "22222222-0000-4000-8000-000000000022";
const to = "cccccccc-0000-4000-8000-000000000003";

const signals = {
  amount_usd_cents: 150_000,
  recent: { count: 2, amount_usd_cents: 151_500 },
  receiver_frozen: false,
  receiver_age_seconds: 7_200,
  paid_before: false,
};

const inHours = (h: number) => new Date(Date.now() + h * 3_600_000 + 30_000).toISOString();

function review(id: string, amount: number, hours: number): Review {
  return {
    id, from: "dddddddd-0000-4000-8000-000000000004", to, amount, currency: "USD", state: "in_review",
    created_at: inHours(-1), updated_at: inHours(-1), user_id: sender, review_by: inHours(hours),
    reasons: ["large_amount", "new_wallet"], signals,
  };
}

// A small stand-in for the admin service.
let signedIn: boolean;
let queue: Review[];
let transfers: Record<string, Details>;
let books: Reconciliation | undefined;
let decide: (id: string, verdict: string, note: string) => Response;
let requests: string[];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fail = (status: number, code: string, message: string) => json(status, { error: { code, message } });

beforeEach(() => {
  signedIn = true;
  queue = [review(first, 150_000, 2), review(second, 99_000, 20)];
  transfers = {};
  for (const r of queue) {
    transfers[r.id] = {
      ...r, steps: [{ step: "hold", outcome: "succeeded", created_at: r.created_at }], sender_transfers: [],
      decisions: [{ decision: "review", reasons: r.reasons, decided_by: "risk engine", signals, created_at: r.created_at }],
    };
  }
  books = { status: "succeeded", finished_at: new Date().toISOString(), checks: 4, discrepancies: [] };
  decide = (id, verdict, note) => {
    const t = transfers[id]!;
    t.state = verdict === "approve" ? "funds_held" : "compensating";
    delete t.review_by;
    t.decisions.push({ decision: verdict as "approve", reasons: [], decided_by: me.id, note, created_at: new Date().toISOString() });
    queue = queue.filter((r) => r.id !== id);
    return json(200, t);
  };
  requests = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    requests.push(`${init.method} ${path}`);
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    if (path === "/api/session" && init.method === "POST") {
      if (body.password !== "correct") return fail(401, "unauthenticated", "unauthenticated");
      signedIn = true;
      return json(200, me);
    }
    if (!signedIn) return fail(401, "unauthenticated", "unauthenticated: sign in first");
    if (path === "/api/session" && init.method === "DELETE") {
      signedIn = false;
      return new Response(null, { status: 204 });
    }
    if (path === "/api/session") return json(200, me);
    if (path.startsWith("/api/reviews")) return json(200, { reviews: queue });
    if (path === "/api/reconciliation") return books ? json(200, books) : fail(404, "not_found", "reconciliation not found");
    const [, , , id = "", verdict] = path.split("/");
    if (!transfers[id]) return fail(404, "not_found", "transfer not found");
    return verdict ? decide(id, verdict, body.note) : json(200, transfers[id]);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = (path = "/") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

it("signs in, and out", async () => {
  signedIn = false;
  const user = userEvent.setup();
  open();
  await user.type(await screen.findByLabelText("Email"), me.email);
  await user.type(screen.getByLabelText("Password"), "wrong");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect((await screen.findByRole("alert")).textContent).toBe("That email and password don't match.");

  await user.clear(screen.getByLabelText("Password"));
  await user.type(screen.getByLabelText("Password"), "correct{Enter}");
  const nav = await screen.findByRole("navigation", { name: "Review queue" });
  await within(nav).findByText("$1,500.00");

  await user.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByLabelText("Email");
  expect(screen.queryByText("$1,500.00")).toBeNull();
});

it("goes back to the sign-in page when the session is over", async () => {
  open();
  await screen.findByText("$990.00");
  signedIn = false;
  await userEvent.click(screen.getByText("$990.00"));
  await screen.findByLabelText("Password");
});

it("lists the queue, with the time left and the reasons", async () => {
  open();
  const row = (await screen.findByText("$1,500.00")).closest("a")!;
  expect(within(row).getByText("2h")).toBeTruthy();
  expect(within(row).getByText("Large amount, New wallet")).toBeTruthy();
  expect(await screen.findByText(/^Books balance/)).toBeTruthy();
});

it("says why a transfer was held, and approves it with a note", async () => {
  const user = userEvent.setup();
  open(`/transfers/${first}`);
  await screen.findByText("$1,500.00 is large enough to always need a review.");
  expect(screen.getByText("The receiving wallet was only 2h old.")).toBeTruthy();

  // Without a note, nothing is sent.
  await user.click(screen.getByRole("button", { name: "Approve $1,500.00" }));
  await screen.findByText("Write a note first.");
  expect(requests.some((r) => r.endsWith("/approve"))).toBe(false);

  await user.type(screen.getByLabelText(/^Why\?/), "  Called Alice.  ");
  await user.click(screen.getByRole("button", { name: "Approve $1,500.00" }));
  await screen.findByText("Approved. The money is on its way.");
  await screen.findByText("You approved it");
  expect(transfers[first]!.decisions.at(-1)!.note).toBe("Called Alice.");

  // On to the next one, with an empty note.
  await user.click(screen.getByRole("link", { name: "Next: $990.00" }));
  await screen.findByRole("button", { name: "Approve $990.00" });
  expect((screen.getByLabelText(/^Why\?/) as HTMLTextAreaElement).value).toBe("");
});

it("says so when someone else decided first", async () => {
  const user = userEvent.setup();
  decide = (id) => {
    transfers[id]!.state = "completed";
    return fail(409, "conflict", "conflict: transfer is not in review");
  };
  open(`/transfers/${first}`);
  await user.type(await screen.findByLabelText(/^Why\?/), "No.");
  await user.click(screen.getByRole("button", { name: "Reject" }));
  await screen.findByText("Someone else decided on this transfer first. Nothing was changed.");
});

it("keeps the note when a decision fails", async () => {
  const user = userEvent.setup();
  decide = () => fail(502, "unavailable", "internal server error");
  open(`/transfers/${first}`);
  await user.type(await screen.findByLabelText(/^Why\?/), "Called Alice.");
  await user.click(screen.getByRole("button", { name: "Reject" }));
  await screen.findByText(/^Not decided yet\./);
  expect((screen.getByLabelText(/^Why\?/) as HTMLTextAreaElement).value).toBe("Called Alice.");
});

it("leaves a reviewer's own transfer to someone else", async () => {
  transfers[first]!.user_id = me.id;
  open(`/transfers/${first}`);
  await screen.findByText("You sent this transfer, so another reviewer has to decide on it.");
  expect(screen.queryByRole("button", { name: /^(Approve|Reject)/ })).toBeNull();
});

it("opens a transfer by its ID", async () => {
  const user = userEvent.setup();
  open();
  const find = await screen.findByLabelText("Open a transfer by ID");
  await user.type(find, "2222{Enter}");
  await screen.findByText("That isn't a whole transfer ID.");
  await user.clear(find);
  await user.type(find, `${second}{Enter}`);
  await screen.findByRole("heading", { name: "$990.00" });
});

it("shows what doesn't add up", async () => {
  books!.discrepancies = [{ check: "balance", ref: to, currency: "USD", expected: 1000, actual: 900 }];
  open("/reconciliation");
  await screen.findByRole("heading", { name: "1 discrepancy" });
  await screen.findByText("-$1.00");
});

it("tells the server when nobody is there", async () => {
  const sent: (string | undefined)[] = [];
  vi.stubGlobal("fetch", async (_: string, init: { headers: Record<string, string> }) => {
    sent.push(init.headers["X-Unattended"]);
    return json(200, me);
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    window.dispatchEvent(new Event("keydown"));
    await api.whoami();
    vi.setSystemTime(Date.now() + 61_000);
    await api.whoami();
    window.dispatchEvent(new Event("pointermove"));
    await api.whoami();
  } finally {
    vi.useRealTimers();
  }
  expect(sent).toEqual([undefined, "1", undefined]);
});

it("doesn't claim that unchecked books balance", async () => {
  books = undefined;
  open();
  await screen.findByText("Books: not checked yet");
  await waitFor(() => expect(screen.queryByText(/^Books balance/)).toBeNull());
});
