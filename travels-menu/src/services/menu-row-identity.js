"use strict";
// Pure WP02 contract/classification. WP04 supplies actual provider completion,
// validated structured sections and server-assigned event identities. No calls,
// dispatch, stream parser, automatic retries or network work are performed here.
const C = require("./v15-contract");
const M = require("./menu-contract");
const normalized = value => value === null ? null : value.normalize("NFC").trim().replace(/\s+/gu, " ");
function comparisonKey(item, title) {
  const p = item.original_price;
  return C.canonical([normalized(item.original_name), normalized(title), normalized(item.original_spec_text),
    p.kind, p.kind === "fixed" ? M.decimal(p.amount).toString() : null,
    p.printed_currency === null ? null : p.printed_currency.toUpperCase(), normalized(p.raw_text)]);
}
function candidates(context, sections) {
  M.shape(context, ["call_id", "image_id", "preset_id", "result_generation_id", "prompt_version_id", "system_prompt_version"]);
  C.uuid(context.call_id); C.uuid(context.image_id); C.uuid(context.result_generation_id);
  if (!M.PRESETS.includes(context.preset_id)) C.fail("INVALID_PAYLOAD");
  const seen = new Set();
  return sections.flatMap((section, sectionIndex) => {
    M.shape(section, ["original_title", "chinese_title", "items", ...(M.isV2(context.system_prompt_version) ? M.descriptionKeys : [])]);
    if (M.isV2(context.system_prompt_version)) M.descriptions(section);
    if (section.chinese_title !== null && (typeof section.chinese_title !== "string" || !section.chinese_title.trim() || section.chinese_title !== section.chinese_title.trim())) C.fail("INVALID_PAYLOAD");
    if (!Array.isArray(section.items) || (section.original_title !== null && (typeof section.original_title !== "string" || !section.original_title.trim() || section.original_title !== section.original_title.trim()))) C.fail("INVALID_PAYLOAD");
    if (!section.items.length) return [];
    const origin = { call_id: context.call_id, event_seq: section.items[0].event_seq };
    return section.items.map((raw, itemIndex) => {
      M.shape(raw, ["event_seq", "original_name", "original_spec_text", "chinese_name", "chinese_state", "explanation", "original_price", ...(Object.hasOwn(raw ?? {}, M.NOTE_KEY) ? [M.NOTE_KEY] : [])]);
      if (!Number.isSafeInteger(raw.event_seq) || raw.event_seq < 1 || seen.has(raw.event_seq) ||
          typeof raw.original_name !== "string" || !raw.original_name.trim() ||
          (raw.original_spec_text !== null && (typeof raw.original_spec_text !== "string" || !raw.original_spec_text.trim() || Buffer.byteLength(raw.original_spec_text) > 1024))) C.fail("INVALID_PAYLOAD");
      seen.add(raw.event_seq); M.money(raw.original_price);
      const group = { group_id: M.groupID(context.image_id, context.preset_id, context.result_generation_id, origin),
        original_title: section.original_title, chinese_title: section.chinese_title, ...(M.isV2(context.system_prompt_version) ? Object.fromEntries(M.descriptionKeys.map(k => [k,section[k]])) : {}), order_key: sectionIndex, origin };
      const provenance = { ...context, event_seq: raw.event_seq, recognition_basis: "model_recognized", independent_image_evidence: "not_verified" };
      const item = { group_id: group.group_id, order_key: itemIndex, original_name: raw.original_name, original_spec_text: raw.original_spec_text,
        chinese_name: raw.chinese_name, chinese_state: raw.chinese_state, explanation: raw.explanation, original_price: raw.original_price,
        ...(Object.hasOwn(raw, M.NOTE_KEY) ? { [M.NOTE_KEY]: raw[M.NOTE_KEY] } : {}),
        quantity: 0, manual_price: { kind: "none" }, provenance };
      provenance.readonly_item_digest = M.readonlyDigest(item);
      M.validateItem({ ...item, dish_id: M.rowID(provenance) }, context.image_id, context.preset_id, context.result_generation_id);
      return { item, group, sectionIndex, itemIndex, key: comparisonKey(raw, section.original_title), reason: null, old: null };
    });
  });
}
function classify({ context, sections, baseline = { groups: [], items: [] }, providerComplete = false, conflictingEventSeqs = [], verifiedBaseline = false }) {
  const rows = candidates(context, sections), oldGroups = new Map(baseline.groups.map(g => [g.group_id, g]));
  const oldKeys = new Map(), newKeys = new Map();
  for (const item of baseline.items) {
    const group = oldGroups.get(item.group_id); if (!group) C.fail("INVALID_PAYLOAD");
    const p = item.provenance;
    if (p.image_id !== context.image_id || p.preset_id !== context.preset_id || p.result_generation_id !== context.result_generation_id || (!verifiedBaseline && M.readonlyDigest(item) !== p.readonly_item_digest) || M.rowID(p) !== item.dish_id) C.fail("INVALID_PAYLOAD");
    const key = comparisonKey(item, group.original_title); oldKeys.set(key, [...(oldKeys.get(key) ?? []), item]);
  }
  for (const row of rows) newKeys.set(row.key, [...(newKeys.get(row.key) ?? []), row]);
  const retry = baseline.items.length > 0, groupClaims = new Map(), sectionGroups = new Map();
  if (retry) {
    for (const row of rows) {
      const matches = oldKeys.get(row.key) ?? [];
      if (matches.length === 1 && newKeys.get(row.key).length === 1) row.old = matches[0];
      else if (matches.length || newKeys.get(row.key).length > 1) row.reason = "AMBIGUOUS_OLD_ROW";
    }
    for (const [index] of sections.entries()) {
      const inSection = rows.filter(r => r.sectionIndex === index), matched = inSection.filter(r => r.old);
      const groupIDs = new Set(matched.map(r => r.old.group_id));
      if (groupIDs.size > 1) for (const row of inSection) row.reason = "AMBIGUOUS_GROUP";
      if (groupIDs.size === 1) {
        const id = [...groupIDs][0]; sectionGroups.set(index, id);
        groupClaims.set(id, [...(groupClaims.get(id) ?? []), index]);
        for (let i = 1; i < matched.length; i++) if (matched[i].old.order_key <= matched[i - 1].old.order_key) for (const row of inSection) row.reason = "ORDER_CONFLICT";
      }
    }
    for (const indexes of groupClaims.values()) if (indexes.length > 1) for (const row of rows.filter(r => indexes.includes(r.sectionIndex))) row.reason = "AMBIGUOUS_GROUP";
    let previous = -1;
    for (const [index, id] of sectionGroups) {
      const order = oldGroups.get(id).order_key;
      if (order < previous) for (const row of rows) row.reason ||= "ORDER_CONFLICT";
      previous = order;
    }
  }
  for (const row of rows) {
    const mapped = sectionGroups.get(row.sectionIndex);
    if (mapped) row.group = structuredClone(oldGroups.get(mapped));
    else if (retry && baseline.groups.filter(g => normalized(g.original_title) === normalized(row.group.original_title)).length > 1) row.reason ||= "AMBIGUOUS_GROUP";
    if (retry && (!providerComplete || conflictingEventSeqs.includes(row.item.provenance.event_seq))) row.reason ||= "AMBIGUOUS_OLD_ROW";
  }
  const allOldMatched = rows.filter(r => r.old && !r.reason).length === baseline.items.length;
  const hasConflict = rows.some(r => r.reason);
  for (const row of rows) {
    const mapped = sectionGroups.get(row.sectionIndex);
    if (retry && !row.old && !row.reason) {
      const scope = mapped ? baseline.items.filter(i => i.group_id === mapped) : [];
      const spec = normalized(row.item.original_spec_text), priceText = normalized(row.item.original_price.raw_text), title = normalized(row.group.original_title);
      const extra = (spec !== null && !scope.some(i => normalized(i.original_spec_text) === spec)) ||
        (priceText !== null && !scope.some(i => normalized(i.original_price.raw_text) === priceText)) ||
        (title !== null && !baseline.groups.some(g => normalized(g.original_title) === title) && sections.filter(s => normalized(s.original_title) === title).length === 1);
      if (!providerComplete || !allOldMatched || hasConflict) row.reason = "AMBIGUOUS_OLD_ROW";
      else if (!extra) row.reason = "INSUFFICIENT_NOVELTY_EVIDENCE";
    }
    row.item.group_id = row.group.group_id;
    row.item.provenance.readonly_item_digest = M.readonlyDigest(row.item);
  }
  const adoptedGroups = [], groupPositions = new Map(), itemPositions = new Map();
  const visibleSections = new Map(sections.map((section,index) => [section,index]).filter(([section]) => section.items.length).map(([,index],order) => [index,order]));
  const events = rows.map(row => {
    const p = row.item.provenance, digest = p.readonly_item_digest;
    if (row.reason) return { type: "item.unresolved", event_seq: p.event_seq, reason_code: row.reason, returned_item_digest: digest, group_id: row.item.group_id };
    if (row.old) return { type: "item.duplicate", event_seq: p.event_seq, matched_existing_dish_id: row.old.dish_id,
      matched_existing_readonly_digest: row.old.provenance.readonly_item_digest, returned_item_digest: digest, group_id: row.old.group_id };
    if (!groupPositions.has(row.group.group_id)) {
      // In retry, section position is already proven consistent with all old
      // rows. The consumer inserts and renumbers presentation only.
      groupPositions.set(row.group.group_id, retry ? visibleSections.get(row.sectionIndex) : groupPositions.size);
      adoptedGroups.push(row.group.group_id);
    }
    const group = { ...row.group, order_key: groupPositions.get(row.group.group_id) };
    const order = retry ? row.itemIndex : (itemPositions.get(group.group_id) ?? 0);
    itemPositions.set(group.group_id, order + 1);
    return { type: "item.complete", event_seq: p.event_seq, group, item: { ...row.item, order_key: order, dish_id: M.rowID(p) } };
  });
  return { events, returned_complete_count: rows.length, new_candidate_count: events.filter(e => e.type === "item.complete").length,
    // Actual adopted is determined by client ACK/checkpoint, never this count.
    adopted_count: null, image_complete: providerComplete && (!retry || allOldMatched) && !events.some(e => e.type === "item.unresolved") };
}

async function persistReceipt(db, context, event) {
  // Caller owns the short transaction. No provider wait takes place here.
  C.uuid(context.call_id);
  if (!Number.isSafeInteger(event.event_seq) || event.event_seq < 1) C.fail("INVALID_PAYLOAD");
  const [[call]] = await db.query("SELECT c.id,c.image_id,b.family_space_id,b.menu_id,b.record_id,b.record_client_id,b.preset_id,b.result_generation_id,b.prompt_version_id,b.system_prompt_version FROM menu_recognition_calls c JOIN menu_recognition_batches b ON b.id=c.batch_id WHERE c.id=? FOR UPDATE", [context.call_id]);
  if (!call || call.image_id !== context.image_id || call.preset_id !== context.preset_id || call.result_generation_id !== context.result_generation_id ||
      call.prompt_version_id !== context.prompt_version_id || call.system_prompt_version !== context.system_prompt_version) C.fail("INVALID_PAYLOAD");
  const kind = event.type === "item.complete" ? "new" : event.type === "item.duplicate" ? "duplicate_existing" : event.type === "item.unresolved" ? "unresolved" : null;
  if (!kind) C.fail("INVALID_PAYLOAD");
  if (kind === "new") {
    if (event.item.ordering) M.validateItemV3({ ...event.item, selections: [] }, context.image_id, context.preset_id, context.result_generation_id);
    else M.validateItem(event.item, context.image_id, context.preset_id, context.result_generation_id);
    if (event.item.provenance.call_id !== context.call_id || event.item.provenance.event_seq !== event.event_seq || event.group?.group_id !== event.item.group_id ||
        M.groupID(context.image_id, context.preset_id, context.result_generation_id, event.group.origin) !== event.item.group_id) C.fail("INVALID_PAYLOAD");
  } else if (kind === "duplicate_existing") {
    const [matched] = await db.query(`SELECT r.group_id,c.image_id,b.family_space_id,b.menu_id,b.record_id,b.record_client_id,b.preset_id,b.result_generation_id
      FROM menu_recognition_item_receipts r JOIN menu_recognition_calls c ON c.id=r.call_id JOIN menu_recognition_batches b ON b.id=c.batch_id
      WHERE r.dish_id=? AND r.item_digest=? AND r.alignment_state='new'`, [event.matched_existing_dish_id, event.matched_existing_readonly_digest]);
    if (!matched.some(row => row.group_id === event.group_id && row.image_id === call.image_id && row.family_space_id === call.family_space_id &&
        row.menu_id === call.menu_id && row.preset_id === call.preset_id && row.result_generation_id === call.result_generation_id &&
        ((row.record_id !== null && row.record_id === call.record_id) || row.record_client_id === call.record_client_id))) C.fail("INVALID_PAYLOAD");
  }
  const values = {
    image_id: context.image_id, item_digest: event.type === "item.complete" ? event.item.provenance.readonly_item_digest : event.returned_item_digest,
    group_id: event.type === "item.complete" ? event.item.group_id : kind === "unresolved" ? null : event.group_id ?? null,
    dish_id: event.type === "item.complete" ? event.item.dish_id : null,
    matched_existing_dish_id: event.matched_existing_dish_id ?? null, matched_existing_readonly_digest: event.matched_existing_readonly_digest ?? null,
    alignment_state: kind, reason_code: event.reason_code ?? null,
    recognition_basis: "model_recognized", independent_image_evidence: "not_verified",
    retry_projection_digest: kind === "new" ? retryProjectionDigest(call, event.group, event.item) : null,
  };
  const [old] = await db.query("SELECT * FROM menu_recognition_item_receipts WHERE call_id=? AND event_seq=?", [context.call_id, event.event_seq]);
  if (old.length) {
    if (Object.keys(values).some(k => old[0][k] !== values[k])) C.fail("OPERATION_PAYLOAD_MISMATCH", 409);
    return false;
  }
  const keys = Object.keys(values);
  await db.query(`INSERT INTO menu_recognition_item_receipts (call_id,event_seq,${keys.join(",")}) VALUES (?, ?, ${keys.map(() => "?").join(",")})`, [context.call_id, event.event_seq, ...Object.values(values)]);
  await db.query("UPDATE menu_recognition_calls SET returned_count_last_observed=returned_count_last_observed+1 WHERE id=?", [context.call_id]);
  return true;
}
async function acknowledgeNewReceipt(db, callID, eventSeq) {
  // This is observation, not a final checkpoint. Unknown adopted_count remains
  // NULL. The ordinary authenticated owner supplies the already-bound call.
  C.uuid(callID);
  if (!Number.isSafeInteger(eventSeq) || eventSeq < 1) C.fail("INVALID_PAYLOAD");
  const [[call]] = await db.query("SELECT id FROM menu_recognition_calls WHERE id=? FOR UPDATE", [callID]);
  const [[receipt]] = await db.query("SELECT alignment_state,client_accepted_at FROM menu_recognition_item_receipts WHERE call_id=? AND event_seq=? FOR UPDATE", [callID, eventSeq]);
  if (!call || receipt?.alignment_state !== "new") C.fail("INVALID_PAYLOAD");
  if (receipt.client_accepted_at !== null) return false;
  await db.query("UPDATE menu_recognition_item_receipts SET client_accepted_at=NOW(3) WHERE call_id=? AND event_seq=?", [callID, eventSeq]);
  await db.query("UPDATE menu_recognition_calls SET adopted_known_count=adopted_known_count+1 WHERE id=?", [callID]);
  return true;
}

function matchRetryV3(rows, baseline, context, trusted, matchKey = row => row.item.retry_fingerprint) {
  const oldGroups = new Map(baseline.groups.map(g => [g.group_id, g]));
  if (oldGroups.size !== baseline.groups.length) C.fail("INVALID_BASELINE");
  const itemByID = new Set();
  const index = new Map();
  for (const item of baseline.items) {
    const group = oldGroups.get(item.group_id);
    if (itemByID.has(item.dish_id) || !group || item.provenance.system_prompt_version !== context.system_prompt_version ||
        item.provenance.prompt_version_id !== context.prompt_version_id ||
        item.group_anchor.core_digest !== group.context.core_digest ||
        item.group_anchor.initial_display_digest !== group.context.initial_display_digest) C.fail("INVALID_BASELINE");
    itemByID.add(item.dish_id);
    M.validateItemV3({ selections: [], ...item }, context.image_id, context.preset_id, context.result_generation_id);
    const bucket = index.get(item.retry_fingerprint) ?? [];
    bucket.push(item); index.set(item.retry_fingerprint, bucket);
  }
  const counts = new Map();
  for (const row of rows) counts.set(matchKey(row), (counts.get(matchKey(row)) ?? 0) + 1);
  const groups = new Map(), claims = new Map();
  let previousGroup = -1, previousItem = -1, matched = 0;
  for (const row of rows) {
    const old = index.get(matchKey(row)) ?? [];
    if (counts.get(matchKey(row)) > 1 || old.length > 1) row.reason = "AMBIGUOUS_OLD_ROW";
    if (!trusted || baseline.unknownMembership) row.reason = "AMBIGUOUS_OLD_ROW";
    if (row.reason || !old.length) continue;
    row.old = old[0];
    const { group_id, order_key } = row.old;
    const prior = groups.get(row.sectionIndex), claimant = claims.get(group_id);
    const oldGroup = oldGroups.get(group_id);
    if ((prior && prior.group_id !== group_id) || (claimant !== undefined && claimant !== row.sectionIndex)) row.reason = "AMBIGUOUS_GROUP";
    else if (oldGroup.order_key < previousGroup || oldGroup.order_key === previousGroup && order_key <= previousItem) row.reason = "ORDER_CONFLICT";
    else {
      groups.set(row.sectionIndex, oldGroup); claims.set(group_id, row.sectionIndex);
      previousGroup = oldGroup.order_key; previousItem = order_key; matched++;
    }
  }

  // W1–W4: every old row must have a unique ordered match. Unmatched
  // candidates need independent printed evidence beyond a name/translation.
  const allMatched = matched === baseline.items.length;
  const conflict = rows.some(row => row.reason);
  const newSectionTitles = new Map();
  for (const { sectionIndex, group } of rows) newSectionTitles.set(sectionIndex, normalized(group.value.original_title));
  const distinctPrintedFields = item => [normalized(item.original_spec_text),
    ...item.ordering.option_groups.flatMap(axis => [normalized(axis.original_label), ...axis.options.map(o => normalized(o.original_label))]),
    ...item.source_evidence.filter(e => e.context_id === null).flatMap(e => e.price_facts.map(f => normalized(f.raw_text))),
  ].filter(Boolean);
  for (const row of rows) {
    if (row.reason || row.old) continue;
    const group = groups.get(row.sectionIndex);
    const title = newSectionTitles.get(row.sectionIndex);
    const scope = group ? baseline.items.filter(i => i.group_id === group.group_id) : [];
    const oldPrinted = new Set(scope.flatMap(distinctPrintedFields));
    const uniqueTitle = title !== null && !baseline.groups.some(g => normalized(g.original_title) === title) &&
      [...newSectionTitles.values()].filter(t => t === title).length === 1;
    if (!allMatched || conflict) row.reason = "AMBIGUOUS_OLD_ROW";
    else if (!group && baseline.groups.filter(g => normalized(g.original_title) === title).length > 1) row.reason = "AMBIGUOUS_GROUP";
    else if (baseline.items.length && !uniqueTitle && !distinctPrintedFields(row.item).some(f => !oldPrinted.has(f))) row.reason = "INSUFFICIENT_NOVELTY_EVIDENCE";
  }
  return { groups, allMatched };
}

function retryProjectionDigest(context, group, item) {
  if (item.ordering) {
    const p = item.provenance;
    return C.hash(["menu-retry-row-proof-v3", context.menu_id, context.image_id, context.preset_id,
      context.result_generation_id, group.group_id, group.context.core_digest, group.context.initial_display_digest,
      item.dish_id, p.readonly_item_digest, item.retry_fingerprint]);
  }
  const p = item.provenance;
  return C.hash({ schema: M.isV2(p.system_prompt_version) ? "menu-retry-row-proof-v2" : "menu-retry-row-proof-v1", menu_id: context.menu_id, image_id: context.image_id, preset_id: context.preset_id,
    result_generation_id: context.result_generation_id,
    group: { group_id: group.group_id, original_title: group.original_title, origin: group.origin, ...(M.isV2(p.system_prompt_version) ? { chinese_title: group.chinese_title, ...Object.fromEntries(M.descriptionKeys.map(k => [k,group[k]])) } : {}) },
    item: { dish_id: item.dish_id, readonly_item_digest: p.readonly_item_digest,
      provenance: { call_id: p.call_id, event_seq: p.event_seq, prompt_version_id: p.prompt_version_id, system_prompt_version: p.system_prompt_version },
      original_name: item.original_name, original_spec_text: item.original_spec_text, original_price: item.original_price } });
}
module.exports = { matchRetryV3, comparisonKey, classify, persistReceipt, acknowledgeNewReceipt, retryProjectionDigest };
