// The public API, as our own gateway serves it.
import { ApiError, send } from "./http";
import { accessToken, dropToken } from "./session";

/** An amount is in minor units, like cents. */
export interface Money {
  amount: number;
  currency: string;
}

export interface User {
  id: string;
  email: string;
}

export interface Wallet {
  id: string;
  currency: string;
  created_at: string;
  balance: Money;
}

export interface Entry {
  id: number;
  transaction_id: string;
  description: string;
  direction: "credit" | "debit"; // a credit is money in
  amount: Money;
  created_at: string;
}

export type State =
  | "pending"
  | "in_review"
  | "funds_held"
  | "completed"
  | "compensating"
  | "failed"
  | "reversed";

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

export interface NewTransfer {
  from: string;
  to: string;
  amount: number;
  currency: string;
}

async function call<T>(method: string, path: string, body?: unknown, key?: string): Promise<T> {
  for (let first = true; ; first = false) {
    const token = await accessToken(); // a 401 from here is final: signed out
    try {
      const headers = { Authorization: `Bearer ${token}`, ...(key && { "Idempotency-Key": key }) };
      return await send<T>(method, path, { body, headers });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) throw err;
      // It ran out early, like after a laptop slept: once more, with a new one.
      dropToken(token);
      if (!first) throw err;
    }
  }
}

const id = encodeURIComponent;

export const api = {
  register: (email: string, password: string) =>
    send<User>("POST", "/v1/auth/register", { body: { email, password } }),
  me: () => call<User>("GET", "/v1/auth/me"),
  wallets: () => call<{ wallets: Wallet[] }>("GET", "/v1/wallets").then((r) => r.wallets),
  openWallet: (currency: string) => call<Wallet>("POST", "/v1/wallets", { currency }),
  entries: (wallet: string, cursor: string) =>
    call<{ entries: Entry[]; next_cursor?: string }>("GET", `/v1/wallets/${id(wallet)}/entries?cursor=${id(cursor)}`),
  // Both move money, so both carry a key: sent twice, they happen once.
  deposit: (wallet: string, amount: Money, key: string) =>
    call<unknown>("POST", `/v1/wallets/${id(wallet)}/deposits`, amount, key),
  send: (t: NewTransfer, key: string) => call<Transfer>("POST", "/v1/transfers", t, key),
  transfers: (cursor: string) =>
    call<{ transfers: Transfer[]; next_cursor?: string }>("GET", `/v1/transfers?limit=10&cursor=${id(cursor)}`),
  transfer: (transfer: string) => call<Transfer>("GET", `/v1/transfers/${id(transfer)}`),
};
