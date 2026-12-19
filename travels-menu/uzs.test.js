"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { test } = require("node:test");
const sharp = require("sharp");
const { createParser } = require("eventsource-parser");
const { createServer } = require("./server");
const { classify, enrichItem } = require("./uzs-price");

test("UZS labels are classified without guessing from a place name", () => {
  assert.deepEqual(classify("45 000 soʻm"), { kind: "fixed", amount: "45000" });
  assert.deepEqual(classify("26.000 soʻm"), { kind: "fixed", amount: "26000" });
  assert.deepEqual(classify("1.234.567 so'm"), { kind: "fixed", amount: "1234567" });
  assert.equal(classify("26.50 so'm").kind, "unknown");
  assert.deepEqual(classify("45\u00a0000 so'm"), { kind: "fixed", amount: "45000" });
  assert.equal(classify("45 000–60 000 soʻm").kind, "range");
  assert.equal(classify("45 000 soʻm / kg").kind, "conditional");
  assert.equal(classify("45000"), null);
  assert.equal(classify("Tashkent 45000"), null);
});

test("a spaced 40 000 and a weighed so'm price are som amounts", () => {
  const item = enrichItem({
    ordering: {
      combinations: [{
        price_status: "unknown",
        original_price: { kind: "unknown", amount: null, printed_currency: null, raw_text: "40 000", tax_basis: "unknown" },
      }, {
        price_status: "unknown",
        original_price: { kind: "unknown", amount: null, printed_currency: null, raw_text: "110 gr 100.000 so'm", tax_basis: "unknown" },
      }],
    },
  });
  assert.equal(item.ordering.combinations[0].price_status, "confirmed");
  assert.equal(item.ordering.combinations[0].original_price.amount, "40000");
  assert.equal(item.ordering.combinations[0].original_price.printed_currency, "UZS");
  assert.equal(item.ordering.combinations[1].original_price.amount, "100000");
  assert.deepEqual(classify("0.5 kg 320.000 so'm"), { kind: "fixed", amount: "320000" });
  assert.equal(classify("45 000 soʻm / kg").kind, "conditional");
});

test("a printed 12.000 is 12000 som even after the released parser stored 12", () => {
  const item = enrichItem({
    ordering: {
      combinations: [{
        price_status: "confirmed",
        original_price: { kind: "fixed", amount: "12", printed_currency: null, raw_text: "12.000", tax_basis: "unknown" },
      }, {
        price_status: "confirmed",
        original_price: { kind: "fixed", amount: "17.5", printed_currency: null, raw_text: "17.500", tax_basis: "unknown" },
      }],
    },
  });
  assert.equal(item.ordering.combinations[0].original_price.amount, "12000");
  assert.equal(item.ordering.combinations[0].original_price.printed_currency, "UZS");
  assert.equal(item.ordering.combinations[1].original_price.amount, "17500");
});

test("the webpage branch prices a fixed soʻm label and keeps ranges unpriced", async () => {
  const menu = { groups: [{ name: "Kitchen", zh: "厨房", dishes: [
    { name: "Plov", zh: "抓饭", price_text: "45 000 soʻm" },
    { name: "Tea", zh: "茶", price_text: "26.000 soʻm" },
    { name: "Soup", zh: "汤", price_text: "45 000–60 000 soʻm" },
    { name: "Meat", zh: "肉", price_text: "45 000 soʻm / kg" },
  ] }] };
  async function* simulated() {
    const text = JSON.stringify(menu);
    for (let start = 0; start < text.length; start += 17) yield { type: "text", text: text.slice(start, start + 17) };
    yield { type: "terminal", complete: true };
  }
  const server = createServer({ run: simulated }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const png = await sharp({ create: { width: 12, height: 12, channels: 3, background: "#fff" } }).png().toBuffer();
    const form = new FormData();
    form.append("image", new Blob([png], { type: "image/png" }), "fixture.png");
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/menu/recognize?mode=fast", { method: "POST", body: form });
    const items = new Map();
    createParser({ onEvent(event) {
      const data = JSON.parse(event.data);
      for (const item of data.changes?.items ?? []) items.set(item.original_name, item.ordering.combinations[0]);
    } }).feed(await response.text());
    assert.equal(items.get("Plov").price_status, "confirmed");
    assert.equal(items.get("Plov").original_price.amount, "45000");
    assert.equal(items.get("Plov").original_price.printed_currency, "UZS");
    assert.equal(items.get("Plov").original_price.raw_text, "45 000 soʻm");
    assert.equal(items.get("Tea").original_price.amount, "26000");
    assert.equal(items.get("Tea").original_price.printed_currency, "UZS");
    assert.ok(items.get("Tea").original_price.cny_amount);
    assert.equal(items.get("Soup").original_price.amount, null);
    assert.equal(items.get("Soup").original_price.printed_currency, "UZS");
    assert.equal(items.get("Meat").original_price.amount, null);
    assert.match(items.get("Meat").original_price.raw_text, /kg/);
  } finally {
    server.close();
  }
});

test("prices that exist only as evidence are recovered and converted to CNY", () => {
  const { attachCny } = require("./fx");
  const evidence = [
    { evidence_id: "a", kind: "price", original: "29.000 so'm" },
    { evidence_id: "b", kind: "price", original: "74.000 so'm" },
    { evidence_id: "c", kind: "price", original: "96.000 so'm" },
  ];
  const rates = { perCny: { UZS: "1812.75708" }, asOf: "now" };
  const priceless = (ids) => ({ ordering: { combinations: [{
    price_status: "unknown", evidence_ids: ids, price_evidence_ids: ids,
    original_price: { kind: "unknown", amount: null, printed_currency: null, raw_text: null, tax_basis: "unknown" },
  }] } });
  const single = attachCny(enrichItem(priceless(["a"]), evidence), rates).ordering.combinations[0];
  assert.equal(single.price_status, "confirmed");
  assert.equal(single.original_price.amount, "29000");
  assert.equal(single.original_price.cny_amount, "16.00");
  const sizes = attachCny(enrichItem(priceless(["b", "c"]), evidence), rates).ordering.combinations[0];
  assert.equal(sizes.original_price.raw_text, "74.000 so'm（约 40.82 元） · 96.000 so'm（约 52.96 元）");
  assert.equal(enrichItem(priceless(["a"])).ordering.combinations[0].price_status, "unknown");
});
