"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { toCny, attachCny } = require("./fx");
const { enrichItem } = require("./uzs-price");

test("som prices convert to yuan with the published rate", () => {
  const rates = { perCny: { UZS: "1802.307616", GBP: "0.11514" }, asOf: "2026-12-09" };
  assert.equal(toCny("26000", "UZS", rates).amount, "14.43");
  assert.equal(toCny("45000", "UZS", rates).amount, "24.97");
  assert.equal(toCny("9", "GBP", rates).amount, "78.17");
  assert.equal(toCny("12.50", "CNY", rates).amount, "12.50");
});

test("each weighed portion in a note gets its own yuan amount once", () => {
  const rates = { perCny: { UZS: "1802.307616" }, asOf: "2026-12-09" };
  const item = attachCny(enrichItem({
    display_note: { original: "110 gr 74.000 so'm · 160 gr 96.000 so'm", chinese: "110克 74.000 so'm" },
    ordering: { combinations: [{ price_status: "unknown", original_price: { kind: "unknown", amount: null, raw_text: null } }] },
  }), rates);
  assert.match(item.display_note.original, /110 gr 74\.000 so'm（约 [\d.]+ 元）/);
  assert.match(item.display_note.original, /160 gr 96\.000 so'm（约 [\d.]+ 元）/);
  assert.match(item.display_note.chinese, /约 [\d.]+ 元/);
  assert.equal(attachCny(item, rates).display_note.original, item.display_note.original);
});
