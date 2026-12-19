import test from "node:test";
import assert from "node:assert/strict";
import { parsePrintedPrice, verifyPrice } from "./price.mjs";

test("Uzbek thousands separator and soʻm", () => {
  const parsed = parsePrintedPrice("45 000 soʻm");
  assert.equal(parsed.amount, "45000");
  assert.equal(parsed.currency, "UZS");
  assert.equal(parsed.kind, "unit");
});

test("mismatch keeps the reprinted amount and a status", () => {
  const checked = verifyPrice({ raw: "45 000 so'm", amount: "4500", currency: "UZS", kind: "unit" });
  assert.equal(checked.status, "mismatch");
  assert.equal(checked.amount, "45000");
  assert.equal(checked.currency, "UZS");
});

test("a printed range is not collapsed into one price", () => {
  const checked = verifyPrice({ raw: "10 000-12 000 so'm", amount: "10000", currency: "UZS" });
  assert.equal(checked.status, "range");
  assert.equal(checked.amount, null);
});
