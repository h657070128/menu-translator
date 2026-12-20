"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { createParser } = require("eventsource-parser");
const sharp = require("sharp");
const Rules = require("./src/services/menu-rules");
const Provider = require("./src/services/menu-provider");
const Price = require("./src/services/menu-printed-price");
const { createServer } = require("./server");

const menu = { currency: "GBP", groups: [{ name: "Grill", zh: "炭烤", price_text: "£7",
  dishes: [{ name: "Corn", zh: "玉米" }, { name: "Fish", zh: "鱼", intro: "鱼肉细嫩。",
    sizes: [{ text: "Small", zh: "小份", price_text: "£9" }, { text: "Large", zh: "大份", price_text: "£16" }] }] }] };

test("complete prompt bytes match both provider request bodies", () => {
  for (const [mode, preset] of [["fast", "qwen_flash_off"], ["detailed", "sol_high"], ["fast-luna", "luna_low"], ["detailed-qwen-max", "qwen_max_low"], ["detailed-flash", "qwen_flash_off"]]) {
    const bundle = Rules.initialFactBundle(preset);
    const body = Provider.requestBody(preset, Buffer.from("fixture"), "", bundle.id);
    const archive = mode === "detailed-flash" ? "fast" : mode;
    assert.equal(readFileSync("prompts/" + archive + ".system.txt", "utf8"), body.instructions ?? body.messages[0].content);
    const instruction = body.messages?.[1].content[0].text ?? body.input[0].content[0].text;
    assert.equal(readFileSync("prompts/" + archive + ".image.txt", "utf8"), instruction);
    const archived = JSON.parse(readFileSync("requests/" + archive + ".json", "utf8"));
    const archiveRequest = Provider.requestBody(preset, Buffer.alloc(0), "", bundle.id);
    assert.deepEqual(archived, archiveRequest);
    if (preset === "qwen_max_low") {
      assert.equal(body.model, "qwen4-max");
      assert.equal(body.reasoning_effort, "low");
      assert.equal(body.max_completion_tokens, 16384);
      assert.equal(body.max_tokens, undefined);
      assert.deepEqual(body.response_format, { type: "json_object" });
    }
  }
});

test("the released price parser leaves an unfamiliar UZS label unpriced", () => {
  assert.equal(Price.price("45 000 soʻm").amount, null);
  assert.equal(Price.price("税込174円").amount, "174");
});

async function* simulated({ preset }) {
  const fixture = structuredClone(menu);
  if (preset !== "qwen_flash_off") {
    fixture.groups[0].choices = [[{ text: "Mild", zh: "原味" }, { text: "Hot", zh: "辣味" }]];
  }
  const text = JSON.stringify(fixture);
  for (let start = 0; start < text.length; start += 13) yield { type: "text", text: text.slice(start, start + 13) };
  yield { type: "terminal", complete: true };
}

test("multipart HTTP and SSE keep the two ordering modes distinct", async () => {
  const server = createServer({ run: simulated }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = "http://127.0.0.1:" + server.address().port;
    const png = await sharp({ create: { width: 24, height: 24, channels: 3, background: "#fff" } }).png().toBuffer();
    for (const [mode, model, preset] of [
      ["fast", "flash", "qwen_flash_off"], ["detailed", "flash", "qwen_flash_off"], ["detailed", "sol", "sol_high"], ["detailed", "luna", "luna_low"], ["detailed", "qwen_max", "qwen_max_low"]
    ]) {
      const form = new FormData();
      form.append("image", new Blob([png], { type: "image/png" }), "fixture.png");
      const response = await fetch(base + "/api/menu/recognize?mode=" + mode + "&model=" + model, { method: "POST", body: form });
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /text\/event-stream/);
      const events = [];
      createParser({ onEvent: event => events.push([event.event, JSON.parse(event.data)]) }).feed(await response.text());
      assert.equal(events[0][1].preset, preset);
      assert.equal(events.at(-1)[1].status, "complete", JSON.stringify(events.at(-1)));
      const items = new Map();
      for (const [, e] of events) for (const item of e.changes?.items ?? []) items.set(item.original_name, item);
      const fish = items.get("Fish");
      assert.ok(fish);
      if (preset === "qwen_flash_off") {
        assert.equal(fish.ordering.option_groups.length, 0);
        assert.deepEqual(fish.ordering.combinations.map(c => c.original_price.amount), [null]);
        assert.match(fish.display_note.original, /Large £16/);
      } else {
        assert.equal(fish.ordering.option_groups.length, 2);
        assert.deepEqual([...new Set(fish.ordering.combinations.filter(c => c.option_ids?.length === 2).map(c => c.original_price.amount))].sort(), ["16", "9"]);
      }
    }
  } finally {
    server.close();
  }
});
