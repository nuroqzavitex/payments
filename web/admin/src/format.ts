const locale = "en-US";

/** money formats an amount in minor units. How many digits they are depends
 * on the currency: 1500 is $15.00, but ¥1,500. */
export function money(minor: number, currency: string): string {
  const f = new Intl.NumberFormat(locale, { style: "currency", currency });
  return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2));
}

const minute = 60;
const hour = 60 * minute;
const day = 24 * hour;

/** duration is the two largest units of a number of seconds: 23h 5m. */
export function duration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (a: number, unitA: string, b: number, unitB: string) =>
    b > 0 ? `${a}${unitA} ${b}${unitB}` : `${a}${unitA}`;
  if (s >= day) return two(Math.floor(s / day), "d", Math.floor((s % day) / hour), "h");
  if (s >= hour) return two(Math.floor(s / hour), "h", Math.floor((s % hour) / minute), "m");
  if (s >= minute) return `${Math.floor(s / minute)}m`;
  return `${s}s`;
}

export type Urgency = "calm" | "soon" | "urgent";

/** timeLeft says how long until a review times out, and how much to worry. */
export function timeLeft(reviewBy: string, now: number): { text: string; urgency: Urgency } {
  const s = (Date.parse(reviewBy) - now) / 1000;
  if (s <= 0) return { text: "Time's up", urgency: "urgent" };
  const text = s < minute ? "<1m" : duration(s);
  return { text, urgency: s < hour ? "urgent" : s < 4 * hour ? "soon" : "calm" };
}

/** ago is for things that just happened. */
export function ago(time: string, now: number): string {
  const s = (now - Date.parse(time)) / 1000;
  return s < 10 ? "just now" : `${duration(s)} ago`;
}

const dateTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
const exact = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "long" });

export const when = (time: string) => dateTime.format(new Date(time));
export const whenExactly = (time: string) => exact.format(new Date(time));

/** shortId is enough of a UUID to tell a few apart. */
export const shortId = (id: string) => id.slice(0, 8);

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isId = (s: string) => uuid.test(s);
