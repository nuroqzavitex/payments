import { describe, expect, it } from "vitest";
import { ago, duration, isId, money, timeLeft } from "./format";

describe("money", () => {
  it.each([
    [1500, "USD", "$15.00"],
    [1500, "JPY", "¥1,500"],
    [1500, "EUR", "€15.00"],
    [123456789, "USD", "$1,234,567.89"],
    [-5, "USD", "-$0.05"],
  ])("%d %s is %s", (minor, currency, want) => expect(money(minor, currency)).toBe(want));

  it("gives Kuwaiti dinars three digits", () => expect(money(1500, "KWD")).toMatch(/1\.500$/));
});

it.each([
  [-5, "0s"],
  [42, "42s"],
  [60, "1m"],
  [3600, "1h"],
  [83_100, "23h 5m"],
  [90_000, "1d 1h"],
])("%d seconds is %s", (s, want) => expect(duration(s)).toBe(want));

it("gets more worried as time runs out", () => {
  const now = Date.parse("2027-01-01T12:00:00Z");
  expect(timeLeft("2027-01-02T11:00:00Z", now)).toEqual({ text: "23h", urgency: "calm" });
  expect(timeLeft("2027-01-01T14:30:00Z", now)).toEqual({ text: "2h 30m", urgency: "soon" });
  expect(timeLeft("2027-01-01T12:00:20Z", now)).toEqual({ text: "<1m", urgency: "urgent" });
  expect(timeLeft("2027-01-01T11:59:00Z", now)).toEqual({ text: "Time's up", urgency: "urgent" });
  expect(ago("2027-01-01T11:58:00Z", now)).toBe("2m ago");
});

it("knows a whole ID from a part of one", () => {
  expect(isId("3f0a1c9e-5b7d-4e2a-9c1f-0a2b3c4d5e6f")).toBe(true);
  expect(isId("3f0a1c9e")).toBe(false);
});
