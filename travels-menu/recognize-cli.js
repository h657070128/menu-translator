"use strict";

const { readFileSync, writeFileSync, writeSync } = require("node:fs");
const { recognize, normalize, visibleResult } = require("./server");
const { latest, quoteForClient } = require("./fx");

const presets = {
  fast: { flash: "qwen_flash_off", sol: "sol_high", luna: "luna_low", qwen_max: "qwen_max_low" },
  detailed: { flash: "qwen_flash_off", sol: "sol_high", luna: "luna_low", qwen_max: "qwen_max_low" },
};

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : "";
}

function emit(text) {
  writeSync(1, text);
}

async function main() {
  const mode = arg("--mode");
  const model = arg("--model");
  const imagePath = arg("--image");
  const resultPath = arg("--result");
  const imageOut = arg("--image-out");
  const preset = presets[mode]?.[model];
  if (!preset || !imagePath || !resultPath || !imageOut) {
    process.stderr.write("usage: recognize-cli --mode fast|detailed --model flash|sol|luna|qwen_max --image PATH --result PATH --image-out PATH\n");
    process.exit(2);
  }
  const key = ["sol_high", "luna_low"].includes(preset) ? "OPENAI_API_KEY" : "QWEN_API_KEY";
  if (!process.env[key]) {
    process.stderr.write("PROVIDER_NOT_CONFIGURED\n");
    process.exit(3);
  }
  const image = await normalize(readFileSync(imagePath));
  writeFileSync(imageOut, image);
  const fxPath = arg("--fx");
  let rates = null;
  if (fxPath) {
    try { rates = JSON.parse(readFileSync(fxPath, "utf8")); } catch { rates = null; }
  }
  if (!rates?.perCny?.UZS) {
    try { rates = await latest(); } catch { rates = null; }
  }
  let seq = 0;
  const outcome = await recognize({
    mode,
    preset,
    image,
    rates,
    send: async (type, data) => {
      seq += 1;
      emit(`event: ${type}\nid: ${seq}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    signal: new AbortController().signal,
  });
  const result = visibleResult(outcome?.data, rates);
  writeFileSync(resultPath, JSON.stringify({
    status: outcome?.status ?? "failed",
    count: result.items.length,
    call_id: outcome?.call_id ?? null,
    fx: quoteForClient(rates),
    result,
  }));
}

main().catch((error) => {
  process.stderr.write(String(error && error.message ? error.message : error));
  process.exit(1);
});
