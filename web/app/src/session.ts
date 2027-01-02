// Who's signed in. The refresh token is in a cookie that scripts can't read.
// The access token is only ever in memory: gone with the page, and no good
// after a few minutes.
import { ApiError, send } from "./http";

interface Tokens {
  access_token: string;
  expires_in: number;
}

const path = "/v1/auth/session";

let current: { token: string; expires: number } | undefined;
let refreshing: Promise<string> | undefined;

function keep(t: Tokens): string {
  // Replaced half a minute early: longer than any request takes.
  current = { token: t.access_token, expires: Date.now() + (t.expires_in - 30) * 1000 };
  return t.access_token;
}

// A refresh token works once, and using it twice ends the session. All our
// tabs share the cookie, so they take turns.
async function refresh(): Promise<string> {
  const run = async () => keep(await send<Tokens>("POST", `${path}/refresh`));
  return navigator.locks ? navigator.locks.request("session", run) : run();
}

/** accessToken is a token that's good for one request. */
export function accessToken(): Promise<string> {
  if (current && Date.now() < current.expires) return Promise.resolve(current.token);
  refreshing ??= refresh().finally(() => (refreshing = undefined));
  return refreshing;
}

/** dropToken is for a token the server turned down. */
export function dropToken(token: string) {
  if (current?.token === token) current = undefined;
}

// Someone else signing in, or us signing out, in another tab: this one must
// not go on with the old account's pages.
const tabs = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("session");

export function onSessionChange(fn: () => void): () => void {
  const listen = () => {
    current = undefined;
    fn();
  };
  tabs?.addEventListener("message", listen);
  return () => tabs?.removeEventListener("message", listen);
}

export async function signIn(email: string, password: string): Promise<void> {
  keep(await send<Tokens>("POST", path, { body: { email, password } }));
  tabs?.postMessage("changed");
}

export async function signOut(): Promise<void> {
  await send("DELETE", path);
  current = undefined;
  tabs?.postMessage("changed");
}

export const isSignedOut = (err: unknown) => err instanceof ApiError && err.status === 401;
