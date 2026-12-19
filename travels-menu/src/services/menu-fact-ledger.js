"use strict";
const C = require("./v15-contract");
const P = require("./menu-projection-v5");
const M = require("./menu-contract");
const Rules = require("./menu-rules");
const Slots = require("./menu-call-slots");

function mismatch() {
  C.fail("MENU_PROJECTION_MISMATCH", 409);
}
function observation(raw) {
  if (raw == null)
    return {
      schema: "menu-call-observation-v5",
      retry_anchor: null,
      projection_receipts: [],
      latest_projection: null,
      final_frontier: null,
      relay_terminal: null
    };
  const v = C.json(raw);
  if (v.schema !== "menu-call-observation-v5" || !Array.isArray(v.projection_receipts)) mismatch();
  return v;
}
function effectiveProjection(v) {
  return Object.hasOwn(v, "capacity_pin") ? v.capacity_pin.projection : v.latest_projection;
}
function projectionReceipt(v, projection) {
  return v.projection_receipts.find(r => r.digest === projection.digest && r.event_seq === projection.origin.event_seq &&
    r.revision === projection.revision);
}
function permitsAcceptance(v, callID, eventSeq) {
  return !Object.hasOwn(v, "capacity_pin") || Boolean(v.capacity_pin.projection?.data.items.some(item =>
    item.origin.call_id === callID && item.origin.event_seq === eventSeq));
}
function validateProjection(ctx, projection) {
  M.shape(projection, ["revision", "digest", "origin", "data"]);
  M.shape(projection.origin, ["call_id", "event_seq", "rule_bundle_id"]);
  C.uuid(projection.origin.call_id);
  if (!Number.isSafeInteger(projection.revision) || projection.revision < 0 ||
      !Number.isSafeInteger(projection.origin.event_seq) || projection.origin.event_seq < 1 ||
      projection.origin.rule_bundle_id !== ctx.system_prompt_version ||
      projection.digest !== P.hash(ctx, projection.revision, projection.data)) mismatch();
}
async function pin(db, b, c, ctx, projection, epoch, requestDigest) {
  const v = observation(c.relay_terminal_observation);
  if (Object.hasOwn(v, "capacity_pin")) {
    if (v.capacity_pin.request_digest !== requestDigest) C.fail("IDEMPOTENCY_CONFLICT", 409);
    return v.capacity_pin;
  }
  if (!c.dispatch_claimed || b.checkpoint_id) C.fail("CAPACITY_PIN_UNAVAILABLE", 409);
  const [[successor]] = await db.query("SELECT id FROM menu_recognition_calls WHERE previous_call_id=? AND dispatch_claimed=TRUE LIMIT 1 FOR UPDATE", [c.id]);
  if (successor) C.fail("CAPACITY_PIN_UNAVAILABLE", 409);
  if (projection !== null) validateProjection(ctx, projection);
  const revision = projection?.revision ?? -1;
  const anchor = v.retry_anchor;
  if (revision < (anchor?.revision ?? -1) || (revision === anchor?.revision && projection?.digest !== anchor.digest)) mismatch();

  // New projections require this call's own persisted receipt. The only
  // inherited projection eligible for a pin is the unchanged retry anchor.
  let producer = c, producing = v;
  if (projection && projection.origin.call_id !== c.id) {
    if (projection.digest !== anchor?.digest || projection.revision !== anchor.revision) mismatch();
    const seen = new Set([c.id]);
    while (producer.id !== projection.origin.call_id) {
      if (!producer.previous_call_id || seen.has(producer.previous_call_id)) mismatch();
      const [[parent]] = await db.query(`SELECT c.*,b.member_id,b.family_space_id,b.menu_id,b.preset_id,
        b.result_generation_id,b.system_prompt_version,b.prompt_version_id,b.record_client_id FROM menu_recognition_calls c
        JOIN menu_recognition_batches b ON b.id=c.batch_id WHERE c.id=? FOR UPDATE`, [producer.previous_call_id]);
      if (!parent?.dispatch_claimed || parent.input_sha256 !== c.input_sha256 || parent.image_id !== c.image_id ||
          ["member_id", "family_space_id", "menu_id", "preset_id", "result_generation_id", "system_prompt_version",
            "prompt_version_id", "record_client_id"].some(key => parent[key] !== b[key])) mismatch();
      const prior = observation(parent.relay_terminal_observation);
      if (producing.retry_anchor?.previous_call_id !== parent.id || !P.same(effectiveProjection(prior), projection)) mismatch();
      seen.add(parent.id);
      producer = parent;
      producing = prior;
    }
  }
  if (projection && !projectionReceipt(producing, projection)) mismatch();
  const [accepted] = await db.query(`SELECT event_seq FROM menu_recognition_item_receipts
    WHERE call_id=? AND client_accepted_at IS NOT NULL`, [c.id]);
  if (accepted.some(row => !projection?.data.items.some(item => item.origin.call_id === c.id &&
    item.origin.event_seq === Number(row.event_seq)))) mismatch();
  const [[record]] = await db.query(`SELECT menu_snapshot FROM records WHERE family_space_id=? AND is_deleted=0 AND
    ${b.record_id === null ? "client_id=?" : "id=?"}`, [b.family_space_id, b.record_id ?? b.record_client_id]);
  const menu = record?.menu_snapshot && C.json(record.menu_snapshot);
  if (menu?.menu_id === b.menu_id) {
    const model = menu.model_results.find(model => model.preset_id === b.preset_id && model.result_generation_id === b.result_generation_id);
    const saved = model?.images.find(image => image.image_id === c.image_id)?.projection_v5;
    if (saved && (revision < saved.revision || (revision === saved.revision && !P.same(saved, projection)))) mismatch();
  }
  const capacity_pin = { projection, frozen_epoch: epoch, request_digest: requestDigest };
  await db.query("UPDATE menu_recognition_calls SET relay_terminal_observation=? WHERE id=?",
    [JSON.stringify({ ...v, capacity_pin }), c.id]);
  return capacity_pin;
}
function seed(previousCall, projection) {
  return {
    ...observation(null),
    retry_anchor: {
      previous_call_id: previousCall,
      revision: projection?.revision ?? null,
      digest: projection?.digest ?? null
    },
    latest_projection: projection
  };
}
function frontier(v) {
  const p = v.latest_projection;
  return p ? {revision: p.revision, digest: p.digest} : null;
}
function terminal(v, wanted) {
  if (!wanted || !P.same(frontier(v), wanted) || v.latest_projection.data.issues.some(i => !i.resolution))
    mismatch();
  return {...v, final_frontier: wanted};
}
function patchData(d) {
  const {revision, previous_digest, digest, event_seq, changes} = d;
  return {revision, previous_digest, digest, event_seq, changes};
}
function selectedRows(event, ctx) {
  return event.changes.items.filter(
      i => i.origin.call_id === ctx.call_id && i.origin.event_seq === event.event_seq);
}
function advance(ctx, raw, event, verifyOnly = false) {
  const v = observation(raw);
  if (!Number.isSafeInteger(event.event_seq) || event.event_seq < 1 ||
      Buffer.byteLength(C.canonical(patchData(event))) > M.MENU_BYTES)
    mismatch();
  const receipt = P.receipt(ctx, event),
        existing =
            v.projection_receipts.find(r => r.revision === event.revision || r.event_seq === event.event_seq);
  if (existing) {
    if (!P.same(receipt, existing)) mismatch();
    return {value: v, replay: true};
  }
  if (verifyOnly || v.final_frontier || v.relay_terminal ||
      (v.projection_receipts.at(-1)?.event_seq ?? 0) >= event.event_seq)
    mismatch();
  const latest = P.apply(ctx, v.latest_projection, event);
  const prior = v.latest_projection?.data ?? P.empty();
  const issued = (kind, id) => event.changes[kind].filter(row => !prior[kind].some(old => old[id] === row[id]));
  const rows = issued("items", "dish_id"), groups = issued("groups", "group_id");
  const sourceMatches = row => row.origin?.call_id === ctx.call_id && row.origin.event_seq === event.event_seq;
  if (rows.length > 1 ||
      rows.some(i => !sourceMatches(i) || i.dish_id !== M.rowID({...ctx, event_seq: event.event_seq})))
    mismatch();
  for (const g of groups)
    if (!sourceMatches(g) ||
        g.group_id !== M.groupID(ctx.image_id, ctx.preset_id, ctx.result_generation_id, g.origin))
      mismatch();
  for (const [kind, id] of [["evidence", "evidence_id"], ["issues", "issue_id"]])
    for (const entry of issued(kind, id))
      if (!sourceMatches(entry) || entry.origin.rule_bundle_id !== ctx.system_prompt_version) mismatch();
  for (const i of event.changes.issues)
    if (i.resolution) {
      if (i.resolution.call_id !== ctx.call_id || i.resolution.event_seq !== event.event_seq ||
          i.resolution.rule_bundle_id !== ctx.system_prompt_version ||
          !Array.isArray(i.resolution.evidence_ids) || !i.resolution.evidence_ids.length ||
          i.resolution.evidence_ids.some(
              id => !latest.data.evidence.some(e => e.evidence_id === id && e.origin.call_id === ctx.call_id)))
        mismatch();
    }
  return {
    value: {...v, projection_receipts: [...v.projection_receipts, receipt], latest_projection: latest},
    replay: false
  };
}
function rowReceipt(ctx, item, group) {
  const hash = C.hash(item);
  if (!group ||
      group.group_id !== M.groupID(ctx.image_id, ctx.preset_id, ctx.result_generation_id, group.origin))
    mismatch();
  return {
    event_seq: item.origin.event_seq,
    image_id: ctx.image_id,
    item_digest: hash,
    group_id: item.group_id,
    group_origin: group.origin,
    dish_id: item.dish_id,
    matched_existing_dish_id: null,
    matched_existing_readonly_digest: null,
    alignment_state: "new",
    reason_code: null,
    recognition_basis: "model_recognized",
    independent_image_evidence: "not_verified",
    retry_projection_digest: hash
  };
}
async function persist(db, a, b, c, ctx, event, verifyOnly = false) {
  require("./menu-meta-proof").bindV3(b, c, ctx);
  if (!Rules.isFactBundle(b.system_prompt_version)) mismatch();
  const live = Slots.liveLeaseForCall(a, c.id);
  const audited = verifyOnly && c.provider === "openai" &&
      observation(c.relay_terminal_observation).relay_terminal?.digest;
  if (b.state !== "open" || b.checkpoint_id || !(live || audited) ||
      Number(b.admission_epoch) !== ctx.admission_epoch)
    return {admitting: false};
  const budget = observation(c.relay_terminal_observation).projection_budget_bytes;
  if (!Number.isSafeInteger(budget)) mismatch();
  const {value, replay} = advance({...ctx, projection_budget_bytes: budget}, c.relay_terminal_observation, event, verifyOnly);
  if (!replay) {
    for (const row of selectedRows(event, ctx)) {
      const {event_seq, group_origin, ...fields} =
          rowReceipt(ctx, row, value.latest_projection.data.groups.find(g => g.group_id === row.group_id));
      const keys = Object.keys(fields);
      await db.query(
          "INSERT INTO menu_recognition_item_receipts (call_id,event_seq," + keys.join(",") + ") VALUES (?,?," +
              keys.map(() => "?").join(",") + ")",
          [c.id, event_seq, ...Object.values(fields)]);
      await db.query(
          "UPDATE menu_recognition_calls SET returned_count_last_observed=returned_count_last_observed+1 WHERE id=?",
          [c.id]);
    }
    await db.query(
        "UPDATE menu_recognition_calls SET relay_terminal_observation=? WHERE id=?",
        [JSON.stringify(value), c.id]);
  }
  return {admitting: true, replay};
}
module.exports = {
  observation,
  effectiveProjection,
  projectionReceipt,
  permitsAcceptance,
  pin,
  seed,
  frontier,
  terminal,
  patchData,
  selectedRows,
  advance,
  rowReceipt,
  persist
};
