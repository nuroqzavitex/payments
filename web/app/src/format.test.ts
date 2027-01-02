import { expect, it } from "vitest";
import { digits, money, parseAmount } from "./format";

it.each([
  ["12.50", "USD", 1250],
  ["12.5", "USD", 1250],
  ["12", "USD", 1200],
  ["0.07", "USD", 7],
  ["1.15", "USD", 115], // 114.99999999999999, in floating point
  ["1000000", "USD", 100_000_000],
  ["1250", "JPY", 1250],
  ["1.234", "KWD", 1234],
  [" 5 ", "EUR", 500],
])("reads %s %s as %d", (text, currency, amount) => expect(parseAmount(text, currency)).toEqual({ amount }));

it.each([
  ["", "USD", /Enter an amount/],
  ["0.00", "USD", /more than zero/],
  ["-5", "USD", /only digits/],
  ["1,234", "USD", /only digits/], // a thousand, or one and a bit?
  ["1e3", "USD", /only digits/],
  ["12.345", "USD", /at most 2 decimals/],
  ["12.5", "JPY", /no decimals/],
  ["1000000.01", "USD", /most at once is \$1,000,000\.00/],
])("refuses %j in %s", (text, currency, error) => expect(parseAmount(text, currency)).toEqual({ error: expect.stringMatching(error) }));

it("knows each currency's digits", () => {
  expect([digits("USD"), digits("JPY"), digits("KWD")]).toEqual([2, 0, 3]);
  expect(money({ amount: 185_000, currency: "JPY" })).toBe("¥185,000");
});
