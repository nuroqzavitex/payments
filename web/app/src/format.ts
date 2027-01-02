import type { Money } from "./api";

const locale = "en-US";

/** How many digits a currency has after the point: two for dollars, none for yen. */
export function digits(currency: string): number {
  return new Intl.NumberFormat(locale, { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

export function money({ amount, currency }: Money): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount / 10 ** digits(currency));
}

const names = new Intl.DisplayNames(locale, { type: "currency" });
export const currencyName = (currency: string) => names.of(currency) ?? currency;

/** The most that one deposit, or one transfer, can move. */
const maxAmount = 100_000_000;

/** parseAmount reads what someone typed, like 12.5, as minor units. It works
 * on the digits themselves: 1.15 * 100 isn't 115. */
export function parseAmount(text: string, currency: string): { amount: number } | { error: string } {
  const decimals = digits(currency);
  const example = decimals > 0 ? `12.${"50".padEnd(decimals, "0")}` : "1250";
  const t = text.trim();
  if (t === "") return { error: "Enter an amount." };
  // 1,234 is a thousand here, and a little over one there: we won't guess.
  const match = /^(\d+)(?:\.(\d+))?$/.exec(t);
  if (!match) return { error: `Use only digits${decimals > 0 ? " and a point" : ""}, like ${example}.` };
  const [, whole = "", fraction = ""] = match;
  if (fraction.length > decimals) {
    return { error: decimals === 0 ? `${currencyName(currency)} has no decimals.` : `Use at most ${decimals} decimals.` };
  }
  const amount = Number(whole + fraction.padEnd(decimals, "0"));
  if (amount === 0) return { error: "Enter more than zero." };
  if (amount > maxAmount) return { error: `The most at once is ${money({ amount: maxAmount, currency })}.` };
  return { amount };
}

const dateTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
export const when = (time: string) => dateTime.format(new Date(time));

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isId = (s: string) => uuid.test(s);

/** shortId is enough of a wallet ID to recognize one you know. */
export const shortId = (id: string) => `${id.slice(0, 8)}…${id.slice(-4)}`;
