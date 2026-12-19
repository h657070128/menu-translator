"use strict";
const C = require("./v15-contract");
const M = require("./menu-contract");
const P = require("./menu-projection-v5");
const F = require("./menu-fact-ledger");
const Rules = require("./menu-rules");
const bad = () => C.fail("INVALID_PAYLOAD", 422);
const changed = () => C.fail("RESULTS_CHANGED", 409);
const rows = image =>
    Object.hasOwn(image, "projection_v5") ? image.projection_v5?.data.items ?? [] : image.items;
function selections(projection, selected, currency) {
  if (!Array.isArray(selected)) bad();
  const dishes = new Map(projection?.data.items.map(x => [x.dish_id, x]) ?? []);
  const seen = new Set();
  for (const entry of selected) {
    M.shape(entry, ["dish_id", "values"]);
    const row = dishes.get(entry.dish_id);
    if (!row || seen.has(entry.dish_id) || !Array.isArray(entry.values) || !entry.values.length) bad();
    seen.add(entry.dish_id);
    const combos = new Map(row.ordering.combinations.map(x => [x.combination_id, x]));
    const ids = new Set();
    let total = 0;
    for (const s of entry.values) {
      M.shape(s, ["combination_id", "quantity", "manual_price"]);
      if (s.combination_id === null) {
        if (!projection.data.evidence.some(
                e => e.kind === "other" && e.owner.dish_id === entry.dish_id &&
                    e.source_path.at(-1) === "order_by_name"))
          bad();
      } else if (!combos.has(s.combination_id))
        bad();
      if (ids.has(s.combination_id) || !Number.isSafeInteger(s.quantity) || s.quantity < 0 || s.quantity > 99)
        bad();
      ids.add(s.combination_id);
      total += s.quantity;
      M.money(s.manual_price, true);
      if (s.manual_price.kind === "fixed" && !/^[A-Z]{3}$/.test(s.manual_price.confirmed_currency ?? "")) bad();
      if (s.quantity === 0 && s.manual_price.kind === "none") bad();
    }
    if (total > 99) bad();
  }
}
function validateData(data, bundle) {
  const identities = {};
  for (const [collection, key] of Object.entries(P.keys)) {
    const ids = new Set();
    for (const row of data[collection]) {
      if (!row || typeof row !== "object" || ids.has(row[key])) bad();
      M.hex(row[key]);
      ids.add(row[key]);
      const pos = row.origin;
      if (!pos || !Number.isSafeInteger(pos.event_seq) || pos.event_seq < 1) bad();
      C.uuid(pos.call_id);
      if (collection === "items" || collection === "groups") {
        if (!Number.isSafeInteger(row.order_key) || row.order_key < 0 || !Array.isArray(row.source_path)) bad();
      } else if (pos.rule_bundle_id !== bundle)
        bad();
    }
    identities[collection] = ids;
  }
  if (data.menu_title !== null) {
    M.shape(data.menu_title, ["original", "chinese", "state", "original_description", "chinese_description"]);
    M.printedText(data.menu_title.original, false, 512);
    M.printedText(data.menu_title.chinese, true, 512);
  }
  for (const v of data.currency_evidence) {
    M.shape(v, ["code", "raw_text"]);
    if (!/^[A-Z]{3}$/.test(v.code)) bad();
    M.printedText(v.raw_text, false, 64);
  }
  for (const g of data.groups) {
    for (const key of ["original_title", "chinese_title"]) M.printedText(g[key], true, 512);
    // The display line joins independently bounded notes and option labels.
    for (const key of ["original_description", "chinese_description"]) M.printedText(g[key], true, M.MENU_BYTES);
  }
  const refs = list => {
    if (!Array.isArray(list) || list.some(id => !identities.evidence.has(id))) bad();
  };
  for (const e of data.evidence) {
    if (!Array.isArray(e.source_path) || !e.owner || !["page", "group", "dish", "size"].includes(e.owner.kind))
      bad();
    if (e.owner.dish_id !== null && !identities.items.has(e.owner.dish_id) ||
        e.owner.group_id !== null && !identities.groups.has(e.owner.group_id))
      bad();
    M.printedText(e.original);
    M.printedText(e.chinese, true);
  }
  for (const row of data.items) {
    if (!identities.groups.has(row.group_id)) bad();
    M.printedText(row.original_name, false, 512);
    M.printedText(row.chinese_name, true, 512);
    for (const key of ["explanation", "original_spec_text", "chinese_spec_text"]) M.printedText(row[key], true);
    const order = M.shape(row.ordering, ["option_groups", "combinations", "presentation"]), options = new Set(),
          active = new Set(), combos = new Set();
    if (!Array.isArray(order.option_groups) || order.option_groups.length > 8 ||
        !Array.isArray(order.combinations))
      bad();
    for (const axis of order.option_groups) {
      if (!Array.isArray(axis.options) || axis.options.length > 32) bad();
      refs(axis.source_evidence_ids);
      for (const o of axis.options) {
        M.hex(o.option_id);
        if (options.has(o.option_id)) bad();
        options.add(o.option_id);
        refs(o.source_evidence_ids);
      }
    }
    for (const c of order.combinations) {
      if (!Array.isArray(c.option_ids) ||
          c.combination_id !== C.hash(["menu-combination-v1", row.dish_id, c.option_ids]) ||
          combos.has(c.combination_id) || typeof c.available !== "boolean" ||
          !["pending", "confirmed", "disputed", "unknown"].includes(c.price_status))
        bad();
      combos.add(c.combination_id);
      if (c.available) {
        if (c.option_ids.length !== order.option_groups.length ||
            c.option_ids.some((id, i) => !order.option_groups[i].options.some(o => o.option_id === id)))
          bad();
        active.add(c.combination_id);
      }
      M.money(c.original_price);
      refs(c.evidence_ids);
      refs(c.price_evidence_ids);
      if ((c.original_price.kind === "fixed") !== (c.available && c.price_status === "confirmed")) bad();
    }
    if (active.size > 256 || !order.presentation ||
        (order.presentation.default_combination_id === null ?
             active.size > 0 :
             !active.has(order.presentation.default_combination_id)))
      bad();
    if (!Array.isArray(order.presentation.price_rows) ||
        order.presentation.price_rows.some(
            r => !Array.isArray(r?.combination_ids) || r.combination_ids.some(id => !active.has(id))))
      bad();
  }
  for (const i of data.issues) {
    if (!i.target || !Array.isArray(i.target.source_path)) bad();
    if (i.resolution !== null) {
      if (!i.resolution) bad();
      refs(i.resolution.evidence_ids);
    }
  }
}
function validate(image, identity, currency) {
  M.shape(image, [
    "image_id", "state", "last_call_id", "last_prompt_version_id", "completion_reason", "projection_v5",
    "selections"
  ]);
  if (!["unrecognized", "partial", "complete", "complete_empty", "source_unavailable"].includes(image.state))
    bad();
  if (image.last_call_id !== null) C.uuid(image.last_call_id);
  if (image.last_prompt_version_id !== null) C.uuid(image.last_prompt_version_id);
  M.printedText(image.completion_reason, true, 64);
  const p = image.projection_v5;
  if (p === null) {
    if (["complete", "complete_empty"].includes(image.state)) bad();
  } else {
    M.shape(p, ["revision", "origin", "digest", "data"]);
    M.shape(p.origin, ["event_seq", "call_id", "rule_bundle_id"]);
    C.uuid(p.origin.call_id);
    if (!image.last_call_id || !Number.isSafeInteger(p.revision) || p.revision < 0 ||
        !Rules.isFactBundle(p.origin.rule_bundle_id) || !Number.isSafeInteger(p.origin.event_seq) ||
        p.origin.event_seq < 1 || P.hash(identity, p.revision, p.data) !== p.digest)
      bad();
    M.shape(p.data, ["menu_title", "currency_evidence", "items", "groups", "evidence", "issues"]);
    if (!Object.keys(P.keys).every(k => Array.isArray(p.data[k])) || !Array.isArray(p.data.currency_evidence) ||
        image.state === "unrecognized" || image.state === "complete" && !p.data.items.length ||
        image.state === "complete_empty" && p.data.items.length ||
        image.state.startsWith("complete") && p.data.issues.some(i => !i.resolution))
      bad();
    validateData(p.data, p.origin.rule_bundle_id);
  }
  selections(p, image.selections, currency);
}
async function verify(db, {model, image, source, lookup, member, priorImage, priorModel}) {
  const id = image.last_call_id, p = image.projection_v5;
  if (!id) {
    if (p || priorImage?.projection_v5 || !["unrecognized", "source_unavailable"].includes(image.state)) bad();
    return;
  }
  const c = await lookup(id);
  const ref = C.json(c.image_refs).find(s => s.image_id === source.image_id);
  if (c.member_id !== member || !Rules.isFactBundle(c.system_prompt_version) || !c.dispatch_claimed ||
      c.preset_id !== model.preset_id || c.result_generation_id !== model.result_generation_id ||
      (p && c.system_prompt_version !== p.origin.rule_bundle_id) || c.image_id !== image.image_id || c.input_sha256 !== source.input_sha256 ||
      c.prompt_version_id !== image.last_prompt_version_id || !ref ||
      ref.media_client_id !== source.media_client_id || ref.source_sha256 !== source.source_sha256 ||
      ref.original_order !== source.original_order)
    bad();
  if (priorModel && priorModel.result_generation_id !== model.result_generation_id &&
      c.mode !== "replace_model")
    bad();
  const v = F.observation(c.relay_terminal_observation);
  if (!P.same(F.effectiveProjection(v), p)) changed();
  const [children] = await db.query(
      "SELECT id FROM menu_recognition_calls WHERE previous_call_id=? AND dispatch_claimed=TRUE LIMIT 1", [id]);
  if (children.length) changed();
  const visited = new Set();
  let call = c, obs = v;
  let producer = !p, saved = !priorImage?.projection_v5;
  while (true) {
    if (visited.has(call.id)) bad();
    visited.add(call.id);
    for (const r of obs.projection_receipts) {
      if (p && call.id === p.origin.call_id && r.digest === p.digest && r.revision === p.revision &&
          r.event_seq === p.origin.event_seq)
        producer = true;
      if (priorImage?.projection_v5?.digest === r.digest && priorImage.projection_v5.origin.call_id === call.id)
        saved = true;
    }
    if (!call.previous_call_id) break;
    const parent = await lookup(call.previous_call_id);
    if (!parent.dispatch_claimed || parent.member_id !== member || [
          "system_prompt_version", "result_generation_id", "image_id", "input_sha256", "preset_id",
          "prompt_version_id"
        ].some(k => c[k] !== parent[k]))
      bad();
    const prev = F.observation(parent.relay_terminal_observation);
    if (obs.retry_anchor?.previous_call_id !== parent.id ||
        obs.retry_anchor.digest !== (F.effectiveProjection(prev)?.digest ?? null) ||
        obs.retry_anchor.revision !== (F.effectiveProjection(prev)?.revision ?? null))
      bad();
    call = parent;
    obs = prev;
  }
  if (!producer || !saved) bad();
  if (image.state.startsWith("complete") &&
      (!p || Object.hasOwn(v, "capacity_pin") || !P.same(v.final_frontier, F.frontier(v)) || c.dispatch_state !== "ended" ||
       c.transport_outcome !== "eof" || c.provider_completion !== "complete" ||
       !Number(c.returned_count_exact) || c.provider === "openai" && !v.relay_terminal?.digest))
    bad();
}
module.exports = {
  rows,
  selections,
  validate,
  verify
};
