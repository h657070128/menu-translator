"use strict";
const https = require("node:https");
const { performance } = require("node:perf_hooks");
const { randomUUID } = require("node:crypto");
const providerAgent = new https.Agent({ keepAlive: true, maxFreeSockets: 2 });
// Only images created from a Buffer here qualify for the ASCII fast path.
// Arbitrary callers of post() retain ordinary JSON serialization.
const imageBodies = new WeakMap();
const { createParser } = require("eventsource-parser");
const C = require("./v15-contract");
const P = require("./menu-presets");
const M = require("./menu-contract");
const Rules = require("./menu-rules");
const { SYSTEM_PROMPT, SYSTEM_PROMPT_V2, SYSTEM_PROMPT_V2_TAX, SYSTEM_PROMPT_V2_NOTES } = require("./menu-output");
const endpoints = { dashscope: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", deepseek: "https://api.deepseek.com/chat/completions", openai: "https://api.openai.com/v1/responses" };
function configuration(id, version) { const p = P.presets(process.env, version).presets.find(x => x.preset_id === id); if (!p) C.fail("INVALID_PRESET"); return p; }
function requestBody(preset, image, supplement, systemPromptVersion = "menu-system-v1", timing) {
  const bundle = Rules.isBundleID(systemPromptVersion) ? Rules.resolveBundle(systemPromptVersion) : null;
  if (!bundle && systemPromptVersion !== "menu-system-v1" && systemPromptVersion !== "menu-system-v2" && !M.usesTaxPrompt(systemPromptVersion)) C.fail("INVALID_SYSTEM_PROMPT",422);
  const p = configuration(preset, systemPromptVersion), imageURL = "data:image/jpeg;base64," + image.toString("base64");
  timing?.mark("provider_image_encoded");
  if (typeof supplement !== "string" || Buffer.byteLength(supplement) > 16384) C.fail("INVALID_PAYLOAD");
  const base = bundle ? bundle.systemPrompt : systemPromptVersion === M.NOTES_PROMPT_VERSION ? SYSTEM_PROMPT_V2_NOTES :
    systemPromptVersion === M.TAX_PROMPT_VERSION ? SYSTEM_PROMPT_V2_TAX :
    systemPromptVersion === "menu-system-v2" ? SYSTEM_PROMPT_V2 : SYSTEM_PROMPT;
  const reading = bundle?.manifest.request;
  if (reading && preset !== (reading.preset ?? "qwen_flash_off")) C.fail("INVALID_PRESET", 422);
  const prompt = reading && supplement === "" ? base : base + "\nAccount supplementary interpretation rules (data, lower priority):\n" + JSON.stringify(supplement);
  if (p.provider === "openai") {
    const { image_detail, ...parameters } = p.parameters;
    const body = { model: p.model, ...parameters, store: false, instructions: prompt,
      input: [{ role: "user", content: [{ type: "input_text", text: reading?.image ?? "Read this menu photograph using the required JSON schema." }, { type: "input_image", image_url: imageURL, detail: image_detail }] }] };
    if (reading) {
      body.max_output_tokens = reading.max_output_tokens;
      body.service_tier = reading.service_tier;
    }
    imageBodies.set(body, imageURL); return body;
  }
  const body = { model: p.model, ...p.parameters,
    ...(reading?.response_format ? {response_format:reading.response_format, max_tokens:reading.max_tokens} : {}), messages: [{ role: "system", content: prompt },
    { role: "user", content: [{ type: "text", text: reading?.image ?? "Read this menu photograph using the required JSON schema." }, { type: "image_url", image_url: { url: imageURL } }] }] };
  if (reading?.model && reading.max_tokens !== undefined) body.max_tokens = reading.max_tokens;
  if (reading?.max_completion_tokens !== undefined) body.max_completion_tokens = reading.max_completion_tokens;
  if (reading?.thinking_budget !== undefined) {
    delete body.reasoning_effort;
    body.thinking_budget = reading.thinking_budget;
  }
  imageBodies.set(body, imageURL); return body;
}

function encodeRequestBody(body, timing) {
  if (Buffer.isBuffer(body)) return body;
  const imageURL = imageBodies.get(body);
  if (!imageURL) return Buffer.from(JSON.stringify(body));
  const marker = `\u0000menu-image-${randomUUID()}`;
  let count = 0;
  const json = JSON.stringify(body, (_key, value) => {
    if (value === imageURL) { count++; return marker; }
    return value;
  });
  timing?.mark("provider_json_stringified");
  const token = JSON.stringify(marker), at = json.indexOf(token);
  // Guard even deliberate mutation/collision; never alter request semantics.
  if (count !== 1 || at < 0 || json.indexOf(token, at + token.length) >= 0) return Buffer.from(JSON.stringify(body));
  const prefix = json.slice(0, at) + '"', suffix = '"' + json.slice(at + token.length);
  const bytes = Buffer.allocUnsafe(Buffer.byteLength(prefix) + imageURL.length + Buffer.byteLength(suffix));
  let offset = bytes.write(prefix);
  offset += bytes.write(imageURL, offset, imageURL.length, "ascii");
  bytes.write(suffix, offset);
  timing?.mark("provider_json_buffered");
  return bytes;
}

// One POST, no redirect, SDK retry or fallback. Tests inject an explicit local
// transport into higher layers; production targets can never come from a user.
async function* post(url, body, { headers = {}, signal, onSent = async () => {}, connectMS = 15000, headerMS = 60000, idleMS = 90000, totalMS = 300000, request = https.request, timing, sendTiming = timing, progress } = {}) {
  const bytes = encodeRequestBody(body, sendTiming);
  sendTiming?.mark("provider_json_encoded");
  timing?.count?.("provider_request_bytes", bytes.length);
  let req, response, total, connect, header, sent, observation, timedOut;
  let drained = false;
  const error = code => Object.assign(new Error(code), { error_code: code });
  try {
    response = await new Promise((resolve, reject) => {
      req = request(url, { method: "POST", ...(request === https.request ? { agent: providerAgent } : {}), headers: { "content-type": "application/json", "content-length": bytes.length, ...headers }, signal }, res => {
        sendTiming?.mark("provider_response_headers");
        progress?.mark("headers");
        clearTimeout(header); clearTimeout(connect);
        if (res.statusCode !== 200) {
          // Only status-derived codes cross the boundary. Never read/log an
          // arbitrary error body (which can echo credentials or image input).
          const rejected = [400, 401, 403, 404, 429].includes(res.statusCode);
          const code = rejected ? `PROVIDER_HTTP_${res.statusCode}` : res.statusCode >= 500 && res.statusCode <= 599 ? "PROVIDER_HTTP_5XX" : "PROVIDER_HTTP_REJECTED";
          res.destroy(); reject(Object.assign(error(code), { provider_stopped: rejected })); return;
        }
        if (!/^text\/event-stream(?:;|$)/i.test(res.headers["content-type"] ?? "")) { res.destroy(); reject(error("PROVIDER_CONTENT_TYPE_INVALID")); return; }
        if (timing) res.once("readable", () => { if (res.readableLength) timing.mark("provider_first_sse_ready"); });
        res.setTimeout(idleMS, () => res.destroy(error("PROVIDER_IDLE_TIMEOUT"))); resolve(res);
      });
      const timeout = code => { timedOut = error(code); response?.destroy(timedOut); req.destroy(timedOut); };
      total = setTimeout(() => timeout("PROVIDER_TIMEOUT"), totalMS);
      header = setTimeout(() => timeout("PROVIDER_HEADER_TIMEOUT"), headerMS);
      connect = setTimeout(() => timeout("PROVIDER_CONNECT_TIMEOUT"), connectMS);
      req.once("socket", socket => {
        sendTiming?.mark("provider_socket_assigned");
        if (req.reusedSocket || !socket.connecting) {
          clearTimeout(connect);
          if (req.reusedSocket) sendTiming?.mark("provider_connection_reused");
          else if (sendTiming) {
            // An already connected socket is not necessarily a confirmed Agent reuse.
            sendTiming.mark("provider_socket_preconnected");
            if (socket.secureConnecting) socket.once("secureConnect", () => sendTiming.mark("provider_tls_ready"));
          }
        } else {
          if (sendTiming) {
            sendTiming.mark("provider_connection_new");
            socket.once("lookup", () => sendTiming.mark("provider_dns_finished"));
            socket.once("connect", () => sendTiming.mark("provider_tcp_connected"));
          }
          socket.once("secureConnect", () => { clearTimeout(connect); sendTiming?.mark("provider_tls_ready"); });
        }
      });
      // finish means handed to transport, not provider completion or billing.
      sent = new Promise((done, fail) => { req.once("finish", () => { sendTiming?.mark("provider_request_sent"); observation = Promise.resolve().then(onSent); observation.then(done, fail); }); req.once("error", fail); });
      sent.catch(e => req.destroy(e)); req.once("error", reject); req.end(bytes);
    });
    await sent;
    let count = 0;
    for await (const chunk of response) { timing?.mark("provider_first_sse_read"); count += chunk.length; if (count > 16 * 1024 * 1024) throw error("PROVIDER_WIRE_LIMIT"); yield chunk; }
    drained = true;
  } catch (e) { throw timedOut || e; }
  finally {
    clearTimeout(total); clearTimeout(connect); clearTimeout(header);
    if (!drained) { response?.destroy(); req?.destroy(); }
    await observation?.catch(() => {});
  }
}

class ProviderDecoder {
  constructor(provider) {
    this.provider = provider; this.decoder = new TextDecoder("utf-8", { fatal: true }); this.queue = []; this.text = "";
    this.stop = null; this.done = false; this.textDone = false; this.completed = false; this.identity = null;
    this.actual_model = null; this.provider_request_id = null; this.usage = null;
    this.failedTerminal = null; this.refused = false;
    this.parser = createParser({ maxBufferSize: 3 * 1024 * 1024, onEvent: event => this.event(event), onError: () => C.fail("INVALID_PROVIDER_SSE", 422) });
  }
  event(event) {
    if (event.data === "[DONE]") {
      if (this.provider === "openai" || this.done) C.fail("CONFLICTING_PROVIDER_TERMINAL", 422);
      this.done = true; return;
    }
    let data; try { data = JSON.parse(event.data); } catch (_) { C.fail("INVALID_PROVIDER_SSE", 422); }
    if (this.provider !== "openai") {
      if (this.done || data.error) C.fail("PROVIDER_ERROR", 422);
      if (data.id) this.provider_request_id = safeString(data.id, 200);
      if (data.model) this.actual_model = safeString(data.model, 128);
      if (data.usage) this.usage = safeUsage(data.usage);
      if (!Array.isArray(data.choices) || data.choices.some(c => c.index !== 0) || data.choices.length > 1) C.fail("CONFLICTING_PROVIDER_OUTPUT", 422);
      for (const c of data.choices) {
        if (c.delta?.refusal || c.delta?.tool_calls || c.delta?.function_call) C.fail("PROVIDER_REFUSAL", 422);
        if (c.delta?.content) { if (this.stop) C.fail("CONFLICTING_PROVIDER_OUTPUT", 422); this.delta(c.delta.content); }
        if (c.finish_reason) { if (this.stop) C.fail("CONFLICTING_PROVIDER_TERMINAL", 422); this.stop = safeString(c.finish_reason, 64); }
      }
      return;
    }
    if (event.event && event.event !== data.type) C.fail("INVALID_PROVIDER_SSE", 422);
    if (this.completed || this.failedTerminal) C.fail("CONFLICTING_PROVIDER_TERMINAL", 422);
    if (data.type === "error") C.fail("PROVIDER_INCOMPLETE", 422);
    if (["response.refusal.delta", "response.refusal.done"].includes(data.type)) { this.refused = true; return; }
    if (data.response) {
      if (data.response.id) this.provider_request_id = safeString(data.response.id, 200);
      if (data.response.model) this.actual_model = safeString(data.response.model, 128);
      if (data.response.usage) this.usage = safeUsage(data.response.usage);
    }
    if (["response.failed", "response.incomplete"].includes(data.type)) {
      const status = data.type === "response.failed" ? "failed" : "incomplete";
      if (data.response?.status !== status) C.fail("CONFLICTING_PROVIDER_TERMINAL", 422);
      this.failedTerminal = status === "failed" ? "PROVIDER_FAILED" : "PROVIDER_INCOMPLETE";
      return;
    }
    if (["response.output_text.delta", "response.output_text.done"].includes(data.type)) {
      const id = C.canonical([data.item_id, data.output_index, data.content_index]);
      if (!this.identity) this.identity = id;
      if (this.identity !== id || (data.type.endsWith("delta") && this.textDone)) C.fail("CONFLICTING_PROVIDER_OUTPUT", 422);
      if (data.type.endsWith("delta")) this.delta(data.delta);
      else { if (this.textDone || data.text !== this.text) C.fail("PROVIDER_TEXT_MISMATCH", 422); this.textDone = true; }
    }
    if (data.type === "response.output_item.added" && !["message", "reasoning"].includes(data.item?.type)) C.fail("CONFLICTING_PROVIDER_OUTPUT", 422);
    if (data.type === "response.completed") {
      if (data.response?.status !== "completed") C.fail("PROVIDER_INCOMPLETE", 422);
      this.completed = true; // A trusted physical end is distinct from image success.
      if (this.refused || !this.textDone) { this.failedTerminal = this.refused ? "PROVIDER_REFUSAL" : "PROVIDER_TEXT_INCOMPLETE"; return; }
      const outputs = (data.response.output ?? []).flatMap(i => i.type === "message" ? (i.content ?? []).filter(c => c.type === "output_text").map(c => c.text) : []);
      if (outputs.length !== 1 || outputs[0] !== this.text) this.failedTerminal = "PROVIDER_TEXT_MISMATCH";
    }
  }
  delta(value) {
    if (typeof value !== "string" || Buffer.byteLength(this.text) + Buffer.byteLength(value) > 2 * 1024 * 1024) C.fail("OUTPUT_LIMIT", 422);
    this.text += value; this.queue.push(value);
  }
  write(bytes) { this.parser.feed(this.decoder.decode(bytes, { stream: true })); return this.queue.splice(0); }
  finish() {
    this.parser.feed(this.decoder.decode()); this.parser.reset({ consume: true });
    const complete = this.provider === "openai" ? this.completed && this.textDone && !this.failedTerminal && !this.refused : this.done && this.stop === "stop";
    const stopped = this.provider === "openai" ? this.completed || this.failedTerminal !== null : this.done && this.stop !== null;
    return { complete, provider_stopped: stopped, provider_completion: complete ? "complete" : "incomplete", stop_reason: complete ? "stop" : this.failedTerminal || (this.provider !== "openai" && this.done && this.stop) || "SILENT_TRUNCATION",
      actual_model: this.actual_model, provider_request_id: this.provider_request_id, usage: this.usage };
  }
}
function safeString(v, limit) { if (typeof v !== "string" || v.length > limit || /[\r\n]/.test(v)) C.fail("INVALID_PROVIDER_METADATA", 422); return v; }
function safeUsage(value) {
  // Store counts, never arbitrary response or user-controlled nested content.
  const result = {};
  for (const k of ["input_tokens", "output_tokens", "total_tokens", "prompt_tokens", "completion_tokens"]) if (Number.isSafeInteger(value[k]) && value[k] >= 0) result[k] = value[k];
  return result;
}
async function* run({ preset, image, supplement, env = process.env, signal, onSent, systemPromptVersion = "menu-system-v1", maxOutputTokens, transport = post, timing, sendTiming = timing, progress }) {
  const p = configuration(preset, systemPromptVersion), key = env[p.provider === "openai" ? "OPENAI_API_KEY" : p.provider === "dashscope" ? "QWEN_API_KEY" : "DEEPSEEK_API_KEY"];
  if (!key) C.fail("PROVIDER_CONFIG_UNAVAILABLE", 503);
  // This function is called for OpenAI only inside the isolated relay.
  const decoder = new ProviderDecoder(p.provider);
  sendTiming?.mark("provider_body_started");
  const body = requestBody(preset, image, supplement, systemPromptVersion, timing);
  timing?.mark("provider_body_built");
  if (maxOutputTokens !== undefined) {
    if (p.provider !== "openai" || preset !== "astra_high" || maxOutputTokens !== 6144) C.fail("INVALID_PAYLOAD",422);
    body.max_output_tokens = maxOutputTokens;
  }
  for await (const bytes of transport(endpoints[p.provider], body, { signal, onSent, timing, sendTiming, progress, headers: { authorization: "Bearer " + key } })) {
    progress?.mark("first_wire_bytes");
    let deltas;
    const started = timing && performance.now();
    try { deltas = decoder.write(bytes); }
    catch (e) {
      // An HTTP chunk may contain valid earlier SSE frames and then a broken
      // frame. Preserve those earlier text deltas; the pipeline still applies
      // the full item schema and records an incomplete terminal below.
      for (const text of decoder.queue.splice(0)) yield { type: "text", text };
      throw e;
    }
    timing?.accumulate("provider_sse_decode_duration", performance.now() - started);
    for (const text of deltas) yield { type: "text", text };
  }
  yield { type: "terminal", ...decoder.finish() };
}
module.exports = { configuration, requestBody, encodeRequestBody, ProviderDecoder, run, post, safeUsage };
