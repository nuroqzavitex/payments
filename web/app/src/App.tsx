import { QueryCache, QueryClient, QueryClientProvider, MutationCache, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, Route, Routes } from "react-router";
import { api, type User } from "./api";
import { ApiError } from "./http";
import { Home } from "./Home";
import { SendPage } from "./SendPage";
import { isSignedOut, onSessionChange, signOut } from "./session";
import { Register, SignIn } from "./SignIn";
import { TransferPage } from "./TransferPage";
import { Problem, useTitle } from "./ui";
import { WalletPage } from "./WalletPage";

function newClient() {
  // Any request can find out that the session is over.
  const onError = (err: unknown) => {
    if (isSignedOut(err)) client.setQueryData(["me"], null);
  };
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        staleTime: 2_000,
        // Only what may work the second time.
        retry: (count, err) => count < 2 && err instanceof ApiError && (err.status === 0 || err.status >= 500),
      },
    },
  });
  return client;
}

export function App() {
  const [client] = useState(newClient);
  return (
    <QueryClientProvider client={client}>
      <Session />
    </QueryClientProvider>
  );
}

function Session() {
  const client = useQueryClient();
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () =>
      api.me().catch((err): User | null => {
        if (isSignedOut(err)) return null;
        throw err;
      }),
    staleTime: Infinity,
  });
  // Another account, or none: nothing of the last one may stay on screen.
  const startOver = () => client.resetQueries();
  useEffect(() => onSessionChange(() => client.resetQueries()), [client]);

  if (me.isPending) return null; // a moment: no flash of the sign-in page
  if (me.data === undefined) {
    return (
      <main className="door">
        <Problem error={me.error} retry={() => me.refetch()} />
      </main>
    );
  }
  if (me.data === null) {
    return (
      <Routes>
        <Route path="register" element={<Register onSignIn={startOver} />} />
        <Route path="*" element={<SignIn onSignIn={startOver} />} />
      </Routes>
    );
  }
  return (
    <Routes>
      <Route element={<Layout user={me.data} onSignOut={startOver} />}>
        <Route index element={<Home />} />
        <Route path="register" element={<Home />} />
        <Route path="wallets/:id" element={<WalletPage />} />
        <Route path="send" element={<SendPage />} />
        <Route path="transfers/:id" element={<TransferPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

function Layout({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const leave = useMutation({ mutationFn: signOut, onSuccess: onSignOut });
  return (
    <>
      <header className="bar">
        <Link to="/" className="brand">Payments</Link>
        <nav>
          <NavLink to="/" end>Wallets</NavLink>
          <NavLink to="/send">Send</NavLink>
        </nav>
        <span className="who">{user.email}</span>
        <button type="button" className="plain" disabled={leave.isPending} onClick={() => leave.mutate()}>
          {leave.isError ? "Sign out failed, try again" : "Sign out"}
        </button>
      </header>
      <main className="page">
        <Outlet />
      </main>
    </>
  );
}

function NotFound() {
  useTitle("Not found");
  return (
    <section>
      <h1>There's nothing here</h1>
      <p><Link to="/">Go to your wallets</Link></p>
    </section>
  );
}
