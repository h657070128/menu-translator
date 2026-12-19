"use strict";
const C = require("./v15-contract");
const M = require("./menu-contract");
const keys = {
  groups: "group_id",
  items: "dish_id",
  evidence: "evidence_id",
  issues: "issue_id"
};
const arrays = () => ({groups: [], items: [], evidence: [], issues: []});
const empty = () => ({menu_title: null, currency_evidence: [], ...arrays()});
const origin = (ctx, seq) =>
    ({call_id: ctx.call_id, event_seq: seq, rule_bundle_id: ctx.system_prompt_version});
const fail = () => C.fail("MENU_PROJECTION_MISMATCH", 409);
const same = (a, b) => C.canonical(a) === C.canonical(b);
function hash(ctx, revision, data) {
  return C.hash([
    "menu-image-projection-v5", ctx.menu_id, ctx.image_id, ctx.preset_id, ctx.result_generation_id,
    ctx.input_sha256, revision, data
  ]);
}
function capacityIssueID(origin, target) {
  return C.hash(["menu-facts-capacity-safety", origin.call_id, origin.event_seq, target]);
}
function invalidate(data, issue) {
  const {target, origin} = issue;
  if (issue.issue_id !== capacityIssueID(origin, target) || issue.resolution || !target.dish_id) return;
  const ids = new Set(target.affected_combination_ids);
  const disable = target.field === "option_groups";
  const item = data.items.find(i => i.dish_id === target.dish_id);
  if (!item || !ids.size || !["option_groups", "price_facts"].includes(target.field)) fail();
  const combinations = item.ordering.combinations.map(c => {
    if (!ids.delete(c.combination_id)) return c;
    return {
      ...c,
      available: disable ? false : c.available,
      price_status: "disputed",
      original_price: {
        kind: "unknown",
        amount: null,
        printed_currency: null,
        raw_text: c.original_price.raw_text,
        tax_basis: "unknown"
      }
    };
  });
  if (ids.size) fail();
  const active = new Set(combinations.filter(c => c.available).map(c => c.combination_id));
  const prior = item.ordering.presentation;
  const presentation = {
    ...prior,
    default_combination_id: active.has(prior.default_combination_id) ? prior.default_combination_id :
                                                                       [...active][0] ?? null,
    price_rows: prior.price_rows
                    .map(row => ({...row, combination_ids: row.combination_ids.filter(id => active.has(id))}))
                    .filter(row => row.combination_ids.length)
  };
  data.items =
      data.items.map(i => i !== item ? i : {...i, ordering: {...i.ordering, combinations, presentation}});
}
function reserve(data) {
  // Space for two scoped revocations per dish (price and availability), their
  // bounded lists and one terminal issue, even if a later replacement cannot fit.
  return 2048 +
      data.items.reduce((n, i) => n + 2560 + 145 * i.ordering.combinations.filter(c => c.available).length, 0);
}
// The transport verifies the absolute per-image ceiling before reserving a paid call.
function requireCapacity(bytes, baseline) {
  const floor = (baseline ? Buffer.byteLength(C.canonical(baseline)) : 0) + reserve(baseline?.data ?? empty()) + 2048;
  if (!Number.isSafeInteger(bytes) || bytes < floor || bytes > M.MENU_BYTES) C.fail("MENU_CAPACITY_FULL", 413);
}
function mergeData(previous, changes) {
  M.shape(
      changes,
      [...Object.keys(keys), ...["currency_evidence", "menu_title"].filter(k => Object.hasOwn(changes, k))]);
  const data = {...previous, ...changes};
  for (const [kind, id] of Object.entries(keys)) {
    if (!Array.isArray(changes[kind])) fail();
    const entries = new Map(previous[kind].map(x => [x[id], x]));
    const seen = new Set();
    for (const x of changes[kind]) {
      const identity = x?.[id], old = entries.get(identity);
      if (typeof identity !== "string" || !/^[a-f0-9]{64}$/.test(identity) || seen.has(identity)) fail();
      if (old && !same(old, x)) {
        if (kind === "evidence" || !same(old.origin, x.origin)) fail();
        if (kind === "issues" &&
            (old.resolution || !x.resolution || !same({...old, resolution: x.resolution}, x)))
          fail();
        if ((kind === "items" || kind === "groups") && !same(old.source_path, x.source_path)) fail();
        if (kind === "items" && old.group_id !== x.group_id) fail();
      }
      seen.add(identity);
      entries.set(identity, x);
    }
    data[kind] = [...entries.values()].sort(
        (a, b) => (a.order_key ?? 0) - (b.order_key ?? 0) || (a[id] < b[id] ? -1 : 1));
  }
  for (const i of changes.issues) invalidate(data, i);
  return data;
}
function next(ctx, previous, changes, seq, keepReserve = false) {
  const revision = (previous?.revision ?? -1) + 1, data = mergeData(previous?.data ?? empty(), changes);
  const projection = {revision, digest: hash(ctx, revision, data), origin: origin(ctx, seq), data};
  if (Buffer.byteLength(C.canonical(projection)) + (keepReserve ? reserve(data) : 0) > (ctx.projection_budget_bytes ?? M.MENU_BYTES))
    C.fail("PAYLOAD_TOO_LARGE", 413);
  return projection;
}
function apply(ctx, previous, event) {
  if ((previous?.digest ?? null) !== event.previous_digest) fail();
  const p = next(ctx, previous, event.changes, event.event_seq);
  if (p.digest !== event.digest || p.revision !== event.revision) fail();
  return p;
}
function receipt(ctx, e) {
  const {revision, previous_digest, digest, event_seq, changes} = e;
  return {
    revision,
    previous_digest,
    digest,
    event_seq,
    event_digest: C.hash([
      "menu-projection-receipt-v5", ctx.call_id, ctx.system_prompt_version, ctx.input_sha256,
      {revision, previous_digest, digest, changes}, event_seq
    ])
  };
}
module.exports = {
  requireCapacity,
  capacityIssueID,
  arrays,
  empty,
  origin,
  hash,
  mergeData,
  next,
  apply,
  receipt,
  same,
  keys
};
