import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api, type NewTransfer, type Wallet } from "./api";
import { currencyName, digits, isId, money, parseAmount, shortId } from "./format";
import { useSent } from "./Home";
import { Field, Problem, useTitle, useWallets } from "./ui";
import { errorText } from "./words";

export function SendPage() {
  useTitle("Send money");
  const wallets = useWallets();
  if (wallets.isPending) return <p className="quiet">Loading…</p>;
  if (!wallets.data) return <Problem error={wallets.error} retry={() => wallets.refetch()} />;
  if (wallets.data.length === 0) return <p>You need a wallet first. <Link to="/">Open one</Link></p>;
  return <Send wallets={wallets.data} />;
}

/** A payment that's ready to go. Its key goes with every try of it: however
 * often it's sent, the money moves once. */
interface Ready {
  transfer: NewTransfer;
  key: string;
}

function Send({ wallets }: { wallets: Wallet[] }) {
  const [params] = useSearchParams();
  const [from, setFrom] = useState(
    () => (wallets.find((w) => w.id === params.get("from")) ?? wallets.find((w) => w.balance.amount > 0) ?? wallets[0]!).id,
  );
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [errors, setErrors] = useState<{ to?: string; amount?: string }>({});
  const [ready, setReady] = useState<Ready>();
  const fromId = useId();
  const wallet = wallets.find((w) => w.id === from)!;

  const check = (e: FormEvent) => {
    e.preventDefault();
    const found: typeof errors = {};
    const recipient = to.trim().toLowerCase();
    if (!isId(recipient)) found.to = "Enter the whole wallet ID. The person you're paying can copy it from their wallet's page.";
    else if (recipient === from) found.to = "That's the wallet you're sending from.";
    const parsed = parseAmount(amount, wallet.currency);
    if ("error" in parsed) found.amount = parsed.error;
    else if (parsed.amount > wallet.balance.amount) found.amount = `You have ${money(wallet.balance)} in this wallet.`;
    setErrors(found);
    if (found.to || found.amount || "error" in parsed) return;
    setReady({
      transfer: { from, to: recipient, amount: parsed.amount, currency: wallet.currency },
      key: crypto.randomUUID(),
    });
  };

  if (ready) return <Confirm ready={ready} wallet={wallet} change={() => setReady(undefined)} />;
  return (
    <section>
      <h1>Send money</h1>
      <form className="stack" onSubmit={check} noValidate>
        <div className="field">
          <label htmlFor={fromId}>From</label>
          <select id={fromId} value={from} onChange={(e) => { setFrom(e.target.value); setErrors({}); }}>
            {wallets.map((w) => <option key={w.id} value={w.id}>{currencyName(w.currency)}, {money(w.balance)}</option>)}
          </select>
        </div>
        <Field label="To wallet ID" value={to} error={errors.to} autoComplete="off" spellCheck={false}
          hint={`It has to be a ${wallet.currency} wallet.`}
          onChange={(e) => { setTo(e.target.value); setErrors({ ...errors, to: undefined }); }} />
        <Recent currency={wallet.currency} except={from} pick={(id) => { setTo(id); setErrors({ ...errors, to: undefined }); }} />
        <Field label={`Amount in ${wallet.currency}`} value={amount} error={errors.amount} autoComplete="off"
          inputMode={digits(wallet.currency) > 0 ? "decimal" : "numeric"}
          onChange={(e) => { setAmount(e.target.value); setErrors({ ...errors, amount: undefined }); }} />
        <div className="actions"><button type="submit" className="primary">Continue</button></div>
      </form>
    </section>
  );
}

/** Recent offers the wallets that money got to before. */
function Recent({ currency, except, pick }: { currency: string; except: string; pick: (id: string) => void }) {
  const sent = useSent().data?.pages.flatMap((p) => p.transfers) ?? [];
  const paid = sent.filter((t) => t.state === "completed" && t.currency === currency && t.to !== except).map((t) => t.to);
  const ids = [...new Set(paid)].slice(0, 3);
  if (ids.length === 0) return null;
  return (
    <div className="recent">
      <span className="quiet">Paid before:</span>
      {ids.map((id) => <button key={id} type="button" title={id} onClick={() => pick(id)}>{shortId(id)}</button>)}
    </div>
  );
}

function Confirm({ ready, wallet, change }: { ready: Ready; wallet: Wallet; change: () => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const { transfer, key } = ready;
  const send = useMutation({
    mutationFn: () => api.send(transfer, key),
    onSuccess: (t) => {
      client.setQueryData(["transfer", t.id], t);
      client.invalidateQueries({ queryKey: ["transfers"] });
      navigate(`/transfers/${t.id}`, { replace: true });
    },
  });
  const left = { amount: wallet.balance.amount - transfer.amount, currency: transfer.currency };
  return (
    <section>
      <h1 ref={heading} tabIndex={-1}>Send {money(transfer)}?</h1>
      <p>Check the wallet ID: a payment that's been delivered can't be taken back.</p>
      <dl>
        <div><dt>To</dt><dd><code>{transfer.to}</code></dd></div>
        <div><dt>From</dt><dd>{currencyName(transfer.currency)} wallet, with {money(left)} left after this</dd></div>
      </dl>
      {send.isError && <p className="error" role="alert">{errorText(send.error)} You can safely send it again: it only goes once.</p>}
      <div className="actions">
        <button type="button" className="primary" disabled={send.isPending || send.isSuccess} onClick={() => send.mutate()}>
          {send.isPending ? "Sending…" : `Send ${money(transfer)}`}
        </button>
        <button type="button" disabled={send.isPending || send.isSuccess} onClick={change}>Change it</button>
      </div>
    </section>
  );
}
