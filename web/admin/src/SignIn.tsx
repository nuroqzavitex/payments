import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, ApiError, type User } from "./api";
import { errorText } from "./ui";

function problem(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return "That email and password don't match.";
    if (err.status === 403) return "This account isn't a reviewer. Ask an administrator for access.";
    if (err.status === 429) return "Too many tries. Wait a minute, then try again.";
  }
  return errorText(err);
}

export function SignIn({ onSignIn }: { onSignIn: (user: User) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const signIn = useMutation({ mutationFn: () => api.signIn(email, password), onSuccess: onSignIn });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    signIn.mutate();
  };
  return (
    <main className="signin">
      <form onSubmit={submit}>
        <h1>Review desk</h1>
        <p className="quiet">For reviewers of held transfers.</p>
        <label>
          Email
          <input type="email" name="email" autoComplete="username" required autoFocus value={email}
            onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input type="password" name="password" autoComplete="current-password" required value={password}
            onChange={(e) => setPassword(e.target.value)} />
        </label>
        {signIn.isError && <p className="form-error" role="alert">{problem(signIn.error)}</p>}
        <button type="submit" className="primary" disabled={signIn.isPending}>
          {signIn.isPending ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
