import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Entry, Transfer, Wallet } from "./api";
import { App } from "./App";
import { signOut } from "./session";

const usd = "11111111-0000-4000-8000-000000000011";
const bob = "22222222-0000-4000-8000-000000000022";

// A small stand-in for the gateway, and the services behind it.
let cookie: boolean; // is there a session?
let tokens: number; // how many were given out
let revoked: Set<string>;
let wallets: Wallet[];
let entries: Entry[];
let transfers: Transfer[];
let requests: { method: string; path: string; key: string | undefined; body: unknown }[];
let broken: (path: string) => Response | undefined;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fail = (status: number, code: string, fields?: Record<string, string>) =>
  json(status, { error: { code, message: code, fields } });

const now = () => new Date().toISOString();

beforeEach(() => {
  cookie = true;
  tokens = 0;
  revoked = new Set();
  wallets = [{ id: usd, currency: "USD", created_at: now(), balance: { amount: 5000, currency: "USD" } }];
  entries = [];
  transfers = [];
  requests = [];
  broken = () => undefined;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.split("?")[0]!;
    const headers = init.headers as Record<string, string>;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const method = init.method!;
    requests.push({ method, path, key: headers["Idempotency-Key"], body });
    const issue = () => json(200, { access_token: `token-${++tokens}`, token_type: "Bearer", expires_in: 900 });
    const b = broken(path);
    if (b) return b;
    if (path === "/v1/auth/register") {
      return body.email === "taken@example.com" ? fail(409, "conflict") : json(201, { id: "a", email: body.email });
    }
    if (path === "/v1/auth/session" && method === "POST") {
      if (body.password !== "correct horse battery") return fail(401, "unauthenticated");
      cookie = true;
      return issue();
    }
    if (path === "/v1/auth/session" && method === "DELETE") {
      cookie = false;
      return new Response(null, { status: 204 });
    }
    if (path === "/v1/auth/session/refresh") return cookie ? issue() : fail(401, "unauthenticated");

    const token = headers.Authorization?.replace("Bearer ", "") ?? "";
    if (!token.startsWith("token-") || revoked.has(token)) return fail(401, "unauthenticated");
    if (path === "/v1/auth/me") return json(200, { id: "a", email: "alice@example.com" });
    if (path === "/v1/wallets" && method === "GET") return json(200, { wallets });
    if (path === "/v1/wallets") {
      const w = { id: bob, currency: body.currency, created_at: now(), balance: { amount: 0, currency: body.currency } };
      wallets = [...wallets, w];
      return json(201, w);
    }
    if (path.endsWith("/entries")) return json(200, { entries });
    if (path.endsWith("/deposits")) {
      wallets[0]!.balance.amount += body.amount;
      entries = [{ id: 1, transaction_id: "t", description: "deposit", direction: "credit", amount: body, created_at: now() }];
      return json(201, {});
    }
    if (path === "/v1/transfers" && method === "POST") {
      const t: Transfer = { ...body, id: "33333333-0000-4000-8000-000000000033", state: "pending", created_at: now(), updated_at: now() };
      transfers = [t];
      return json(202, t);
    }
    if (path === "/v1/transfers") return json(200, { transfers });
    const t = transfers.find((x) => path.endsWith(x.id));
    return t ? json(200, t) : fail(404, "not_found");
  });
});

afterEach(async () => {
  cleanup();
  broken = () => undefined;
  await signOut(); // the token is the module's: don't leave it to the next test
  vi.unstubAllGlobals();
});

const open = (path = "/") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

it("creates an account, signs in, and opens a wallet", async () => {
  cookie = false;
  wallets = [];
  const user = userEvent.setup();
  open();
  await user.click(await screen.findByRole("link", { name: "Create an account" }));
  await user.type(screen.getByLabelText("Email"), "taken@example.com");
  await user.type(screen.getByLabelText("Password"), "correct horse battery");
  await user.click(screen.getByRole("button", { name: "Create account" }));
  await screen.findByText(/already an account/);

  await user.clear(screen.getByLabelText("Email"));
  await user.type(screen.getByLabelText("Email"), "alice@example.com{Enter}");
  await screen.findByRole("heading", { name: "Open your first wallet" });
  await user.click(screen.getByRole("button", { name: "US Dollar" }));
  await screen.findByRole("heading", { name: "Your wallets" });
  // It's open: only the other currencies are left.
  await waitFor(() => expect(screen.queryByRole("button", { name: "US Dollar" })).toBeNull());
});

it("says that a password is wrong, and signs out", async () => {
  cookie = false;
  const user = userEvent.setup();
  open();
  await user.type(await screen.findByLabelText("Email"), "alice@example.com");
  await user.type(screen.getByLabelText("Password"), "wrong{Enter}");
  await screen.findByText("That email and password don't match.");
  await user.clear(screen.getByLabelText("Password"));
  await user.type(screen.getByLabelText("Password"), "correct horse battery{Enter}");
  await screen.findByText("$50.00");
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByRole("heading", { name: "Sign in" });
  expect(screen.queryByText("$50.00")).toBeNull();
});

it("refreshes the session once, however many requests wait for it", async () => {
  open();
  await screen.findByText("$50.00");
  const refreshes = () => requests.filter((r) => r.path.endsWith("/refresh")).length;
  expect(refreshes()).toBe(1);
  // The token stops working: one new one, and nobody notices.
  revoked.add("token-1");
  await userEvent.click(screen.getByText("US Dollar"));
  await screen.findByText(/Nothing yet/);
  expect(refreshes()).toBe(2);
});

it("adds money once, even when the first answer gets lost", async () => {
  const user = userEvent.setup();
  open(`/wallets/${usd}`);
  const amount = await screen.findByLabelText("Amount in USD");
  broken = (path) => (path.endsWith("/deposits") ? fail(504, "upstream_timeout") : undefined);
  await user.type(amount, "12.50{Enter}");
  await screen.findByText(/Something went wrong on our side/);
  broken = () => undefined;
  await user.click(screen.getByRole("button", { name: "Add" }));
  await screen.findByText("$12.50 added.");
  await screen.findByText("$62.50");
  const deposits = requests.filter((r) => r.path.endsWith("/deposits"));
  expect(deposits.map((d) => d.body)).toEqual([{ amount: 1250, currency: "USD" }, { amount: 1250, currency: "USD" }]);
  expect(deposits[0]!.key).toBeTruthy();
  expect(deposits[1]!.key).toBe(deposits[0]!.key);

  // The same amount again is another deposit.
  await user.type(amount, "12.50{Enter}");
  await waitFor(() => expect(requests.filter((r) => r.path.endsWith("/deposits"))).toHaveLength(3));
  expect(requests.findLast((r) => r.path.endsWith("/deposits"))!.key).not.toBe(deposits[0]!.key);
});

it("checks a payment, asks, sends it once, and follows it", async () => {
  const user = userEvent.setup();
  open("/send");
  await user.type(await screen.findByLabelText("To wallet ID"), "bob");
  await user.type(screen.getByLabelText("Amount in USD"), "50.01");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByText(/Enter the whole wallet ID/);
  expect(screen.getByText("You have $50.00 in this wallet.")).toBeTruthy();

  await user.clear(screen.getByLabelText("To wallet ID"));
  await user.type(screen.getByLabelText("To wallet ID"), bob);
  await user.clear(screen.getByLabelText("Amount in USD"));
  await user.type(screen.getByLabelText("Amount in USD"), "15");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("heading", { name: "Send $15.00?" });
  expect(screen.getByText(/\$35\.00 left/)).toBeTruthy();
  expect(requests.some((r) => r.method === "POST" && r.path === "/v1/transfers")).toBe(false);

  broken = (path) => (path === "/v1/transfers" ? fail(503, "unavailable") : undefined);
  await user.click(screen.getByRole("button", { name: "Send $15.00" }));
  await screen.findByText(/You can safely send it again/);
  broken = () => undefined;
  await user.click(screen.getByRole("button", { name: "Send $15.00" }));
  await screen.findByText(/usually takes a few seconds/);
  const sent = requests.filter((r) => r.method === "POST" && r.path === "/v1/transfers");
  expect(sent).toHaveLength(2);
  expect(sent[1]!.key).toBe(sent[0]!.key);
  expect(sent[1]!.body).toEqual({ from: usd, to: bob, amount: 1500, currency: "USD" });

  transfers[0]!.state = "completed";
  await screen.findByText("The money is in their wallet.", {}, { timeout: 4000 });
});

it("says why a payment came back, but not which risk rule it was", async () => {
  transfers = [{
    id: "33333333-0000-4000-8000-000000000033", from: usd, to: bob, amount: 1500, currency: "USD",
    state: "reversed", failure_reason: "review_rejected", created_at: now(), updated_at: now(),
  }];
  open();
  const row = (await screen.findByText("To 22222222…0022")).closest("a")!;
  expect(within(row).getByText("Returned")).toBeTruthy();
  await userEvent.click(row);
  await screen.findByText("We checked this payment, and couldn't approve it. The money is back in your wallet.");
});
