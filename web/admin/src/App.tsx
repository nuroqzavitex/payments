import { QueryCache, QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Navigate, Route, Routes } from "react-router";
import { api, ApiError, type User } from "./api";
import { Desk } from "./Desk";
import { ReconciliationPage } from "./Reconciliation";
import { SignIn } from "./SignIn";
import { TransferPage } from "./TransferPage";
import { Problem } from "./ui";

const isSignedOut = (err: unknown) => err instanceof ApiError && err.status === 401;

function newClient() {
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      // Any request can find out that the session is over.
      onError: (err) => {
        if (isSignedOut(err)) client.setQueryData(["session"], null);
      },
    }),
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
  const session = useQuery({
    queryKey: ["session"],
    queryFn: () => api.whoami().catch((err): User | null => {
      if (isSignedOut(err)) return null;
      throw err;
    }),
    staleTime: Infinity,
  });
  // Whoever signs in next starts with nothing of what the last one saw.
  const setUser = (user: User | null) => {
    client.removeQueries({ predicate: (q) => q.queryKey[0] !== "session" });
    client.setQueryData(["session"], user);
  };
  if (session.isPending) return null; // a moment: no flash of the sign-in page
  if (session.data === undefined) {
    return (
      <main className="signin">
        <Problem error={session.error} retry={() => session.refetch()} />
      </main>
    );
  }
  if (session.data === null) return <SignIn onSignIn={setUser} />;
  return (
    <Routes>
      <Route element={<Desk user={session.data} onSignOut={() => setUser(null)} />}>
        <Route index element={null} />
        <Route path="transfers/:id" element={<TransferPage me={session.data} />} />
        <Route path="reconciliation" element={<ReconciliationPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
