import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "./api";
import { ApiError } from "./http";
import { signIn } from "./session";
import { Field, useTitle } from "./ui";
import { errorText } from "./words";

const status = (err: unknown) => (err instanceof ApiError ? err.status : undefined);

interface FormProps {
  title: string;
  button: string;
  busy: string;
  newPassword?: boolean;
  submit: (email: string, password: string) => Promise<void>;
  problem: (err: unknown) => ReactNode;
  children: ReactNode;
}

function Form({ title, button, busy, newPassword, submit, problem, children }: FormProps) {
  useTitle(title);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const go = useMutation({ mutationFn: () => submit(email.trim(), password) });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    go.mutate();
  };
  return (
    <main className="door">
      <p className="brand">Payments</p>
      <form onSubmit={onSubmit}>
        <h1>{title}</h1>
        <Field label="Email" type="email" name="email" autoComplete="username" required autoFocus
          value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label="Password" type="password" name="password" required minLength={newPassword ? 12 : undefined}
          autoComplete={newPassword ? "new-password" : "current-password"}
          hint={newPassword ? "At least 12 characters. A few random words work well." : undefined}
          value={password} onChange={(e) => setPassword(e.target.value)} />
        {go.isError && <p className="error" role="alert">{problem(go.error)}</p>}
        <button type="submit" className="primary" disabled={go.isPending}>{go.isPending ? busy : button}</button>
      </form>
      <p>{children}</p>
    </main>
  );
}

export function SignIn({ onSignIn }: { onSignIn: () => void }) {
  return (
    <Form title="Sign in" button="Sign in" busy="Signing in…"
      submit={async (email, password) => {
        await signIn(email, password);
        onSignIn();
      }}
      problem={(err) => (status(err) === 401 ? "That email and password don't match." : errorText(err))}>
      New here? <Link to="/register">Create an account</Link>
    </Form>
  );
}

export function Register({ onSignIn }: { onSignIn: () => void }) {
  const navigate = useNavigate();
  return (
    <Form title="Create an account" button="Create account" busy="Creating…" newPassword
      submit={async (email, password) => {
        await api.register(email, password);
        await signIn(email, password);
        navigate("/", { replace: true });
        onSignIn();
      }}
      problem={(err) =>
        status(err) === 409
          ? <>There's already an account with this email. <Link to="/">Sign in instead</Link></>
          : errorText(err)}>
      Have an account? <Link to="/">Sign in</Link>
    </Form>
  );
}
