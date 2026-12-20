"use strict";

const { createHash, randomUUID, timingSafeEqual } = require("node:crypto");
const { once } = require("node:events");
const express = require("express");
const Busboy = require("busboy");
const sharp = require("sharp");
const Provider = require("./src/services/menu-provider");
const Rules = require("./src/services/menu-rules");
const Projection = require("./src/services/menu-projection-v5");
const { MenuOutput } = require("./src/services/menu-output");
const { enrichItem } = require("./uzs-price");
const { attachCny, latest, quoteForClient } = require("./fx");
const { createHistory } = require("./history");

const maxBytes = 8 * 1024 * 1024;
const presets = {
  fast: {
    flash: { id: "qwen_flash_off", key: "QWEN_API_KEY" },
    sol: { id: "sol_high", key: "OPENAI_API_KEY" },
    luna: { id: "luna_low", key: "OPENAI_API_KEY" },
    qwen_max: { id: "qwen_max_low", key: "QWEN_API_KEY" }
  },
  detailed: {
    flash: { id: "qwen_flash_off", key: "QWEN_API_KEY" },
    sol: { id: "sol_high", key: "OPENAI_API_KEY" },
    luna: { id: "luna_low", key: "OPENAI_API_KEY" },
    qwen_max: { id: "qwen_max_low", key: "QWEN_API_KEY" }
  }
};
const defaultModel = { fast: "flash", detailed: "flash" };
const error = (status, code) => Object.assign(new Error(code), { status, code });

function readPhoto(req) {
  return new Promise((resolve, reject) => {
    let parser;
    try {
      parser = Busboy({ headers: req.headers, limits: { files: 1, fields: 0, parts: 2, fileSize: maxBytes + 1 } });
    } catch {
      reject(error(400, "INVALID_MULTIPART"));
      return;
    }
    const chunks = [];
    let bytes = 0, invalid = false;
    const badUpload = () => reject(error(400, "INVALID_UPLOAD"));
    parser.once("error", badUpload);
    req.once("aborted", badUpload);
    parser.on("file", (name, file) => {
      if (name !== "image") invalid = true;
      file.on("data", chunk => { bytes += chunk.length; chunks.push(chunk); });
      file.on("limit", () => { invalid = true; });
      file.on("error", badUpload);
    });
    for (const event of ["filesLimit", "fieldsLimit", "partsLimit"]) parser.on(event, () => { invalid = true; });
    parser.on("close", () => {
      if (bytes > maxBytes) reject(error(413, "IMAGE_TOO_LARGE"));
      else if (invalid || bytes === 0) badUpload();
      else resolve(Buffer.concat(chunks));
    });
    req.pipe(parser);
  });
}

async function normalize(buffer) {
  let image;
  try {
    const decoded = sharp(buffer, { failOn: "warning", limitInputPixels: 48_000_000 });
    const { format, pages } = await decoded.metadata();
    if (!["jpeg", "png", "webp"].includes(format) || (pages ?? 1) !== 1) throw new Error();
    image = await decoded.rotate().resize({ width: 4096, height: 4096, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#fff" }).toColourspace("srgb").jpeg({ quality: 90 }).toBuffer();
  } catch {
    throw error(422, "INVALID_IMAGE");
  }
  if (image.length > maxBytes) throw error(413, "NORMALIZED_IMAGE_TOO_LARGE");
  return image;
}

async function recognize({ mode, preset, image, run = Provider.run, send, signal, rates = null }) {
  const bundle = Rules.initialFactBundle(preset);
  const ctx = { menu_id: randomUUID(), image_id: randomUUID(), result_generation_id: randomUUID(),
    call_id: randomUUID(), input_sha256: createHash("sha256").update(image).digest("hex"),
    preset_id: preset, system_prompt_version: bundle.id };
  const reader = new MenuOutput(ctx);
  let projection, terminal;
  await send("call.started", { call_id: ctx.call_id, mode, preset, fx: quoteForClient(rates) });
  const accept = async events => {
    for (const event of events) {
      const next = Projection.apply(ctx, projection, event);
      const changed = new Set(event.changes.items.map(item => item.dish_id));
      for (const issue of event.changes.issues) changed.add(issue.target.dish_id);
      projection = next;
      await send("menu.patch", { revision: next.revision, digest: next.digest, changes: {
        ...event.changes, items: next.data.items.filter(item => changed.has(item.dish_id)).map(item => attachCny(enrichItem(item, next.data.evidence), rates))
      } });
    }
  };
  try {
    for await (const part of run({ preset, image, supplement: "", signal, systemPromptVersion: bundle.id, onSent: async () => {} })) {
      if (part.type === "text") await accept(reader.write(part.text));
      if (part.type === "terminal") terminal = part;
    }
  } catch {
    if (signal?.aborted) return;
  }
  const final = reader.finish(terminal?.complete === true);
  await accept(final.events);
  const count = projection?.data.items.length ?? 0;
  const status = final.image_complete ? (count ? "complete" : "empty") : (count ? "partial" : "failed");
  await send("call.ended", { status, count, revision: projection?.revision ?? null });
  return { status, count, call_id: ctx.call_id, data: projection?.data ?? null };
}

function authorized(req, token) {
  if (!token) return true;
  const actual = Buffer.from(req.get("Authorization") ?? "");
  const expected = Buffer.from("Bearer " + token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function pricedRecord(record) {
  const items = record?.result?.items;
  if (!items) return record;
  return { ...record, result: { ...record.result, items: items.map((item) => attachCny(enrichItem(item, record.result.evidence), record.fx)) } };
}

function visibleResult(data, rates) {
  const empty = { menu_title: null, currency_evidence: [], groups: [], items: [], evidence: [], issues: [] };
  const source = data ?? empty;
  return { ...source, items: (source.items ?? []).map(item => attachCny(enrichItem(item, source.evidence), rates)) };
}

function createServer({ run = Provider.run, env = process.env, history = createHistory(env) } = {}) {
  const app = express();
  let busy = false;
  app.get("/api/menu/history", async (req, res) => {
    if (!history) return res.json({ records: [], page: 1, pageSize: 10, total: 0 });
    const page = Number(req.query.page);
    try { res.json(await history.list(Number.isInteger(page) && page > 0 ? page : 1)); }
    catch { res.status(500).json({ error: "HISTORY_UNAVAILABLE" }); }
  });
  app.delete("/api/menu/history/:id", async (req, res) => {
    if (!/^\d+$/u.test(req.params.id) || !history) return res.status(404).json({ error: "NOT_FOUND" });
    try {
      if (!await history.remove(req.params.id)) return res.status(404).json({ error: "NOT_FOUND" });
      res.json({ deleted: true });
    } catch { res.status(500).json({ error: "HISTORY_UNAVAILABLE" }); }
  });
  app.get("/api/menu/history/:id", async (req, res) => {
    if (!/^\d+$/u.test(req.params.id) || !history) return res.status(404).json({ error: "NOT_FOUND" });
    try {
      const record = await history.get(req.params.id);
      if (!record) return res.status(404).json({ error: "NOT_FOUND" });
      res.json(pricedRecord(record));
    } catch { res.status(500).json({ error: "HISTORY_UNAVAILABLE" }); }
  });
  app.get("/api/menu/history/:id/image", async (req, res) => {
    if (!/^\d+$/u.test(req.params.id) || !history) return res.status(404).end();
    try {
      const row = await history.image(req.params.id);
      if (!row?.image) return res.status(404).end();
      res.set("Content-Type", row.image_type || "image/jpeg").send(row.image);
    } catch { res.status(500).end(); }
  });
  app.post("/api/menu/recognize", async (req, res) => {
    if (!authorized(req, env.MENU_ACCESS_TOKEN)) return res.status(401).json({ error: "UNAUTHORIZED" });
    const mode = req.query.mode;
    if (typeof mode !== "string" || !Object.hasOwn(presets, mode)) return res.status(400).json({ error: "INVALID_MODE" });
    const model = req.query.model ?? defaultModel[mode];
    if (typeof model !== "string" || !Object.hasOwn(presets[mode], model))
      return res.status(400).json({ error: "INVALID_MODEL_FOR_MODE" });
    const { id: preset, key } = presets[mode][model];
    if (run === Provider.run && !env[key]) return res.status(503).json({ error: "PROVIDER_NOT_CONFIGURED" });
    if (busy) return res.status(429).json({ error: "BUSY" });
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    busy = true;
    try {
      const image = await normalize(await readPhoto(req));
      if (controller.signal.aborted) return;
      let rates = null;
      try { rates = await latest(); } catch { rates = null; }
      res.set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
      res.flushHeaders();
      let seq = 0;
      const send = async (type, data) => {
        if (controller.signal.aborted) return;
        const frame = "event: " + type + "\nid: " + ++seq + "\ndata: " + JSON.stringify(data) + "\n\n";
        if (!res.write(frame)) {
          const timeout = setTimeout(() => controller.abort(), 15000);
          try { await once(res, "drain", { signal: controller.signal }); }
          finally { clearTimeout(timeout); }
        }
      };
      const outcome = await recognize({ mode, preset, image, rates, run: opts => run({ ...opts, env }), send, signal: controller.signal });
      if (history && outcome?.data && !controller.signal.aborted) {
        try {
          await history.save({
            mode, model, preset, status: outcome.status, callId: outcome.call_id,
            fx: quoteForClient(rates), result: visibleResult(outcome.data, rates), image,
          });
        } catch (error) {
          console.error("history", error.message);
        }
      }
      res.end();
    } catch (err) {
      if (res.headersSent) res.end();
      else if (!res.destroyed) res.status(err.status ?? 500).json({ error: err.status ? err.code : "RECOGNITION_FAILED" });
    } finally {
      busy = false;
    }
  });
  return app;
}

if (require.main === module) {
  const host = process.env.HOST ?? "127.0.0.1";
  if (host !== "127.0.0.1" && !process.env.MENU_ACCESS_TOKEN) throw new Error("Remote binding requires MENU_ACCESS_TOKEN");
  const server = createServer().listen(Number(process.env.PORT ?? 3000), host);
  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;
}

module.exports = { createServer, recognize, normalize, visibleResult };
