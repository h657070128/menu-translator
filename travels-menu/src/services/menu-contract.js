"use strict";
// menu-v1 is part of the ordinary Record, not a second mutation system.
const C = require("./v15-contract");
const MENU_BYTES = 8 * 1024 * 1024;
const PAGE_BYTES = 12 * 1024 * 1024;
const TAX_PROMPT_VERSION = "menu-system-v2-tax";
const TAX_HEADER = "X-Travels-Menu-Tax";
const NOTES_PROMPT_VERSION = "menu-system-v2-tax-notes";
const NOTE_KEY = "chinese_spec_text";
const TAX_BASES = ["before", "after", "unknown"];
const PRESETS = ["qwen_max_low", "qwen_flash_off", "deepseek_flash_off", "astra_high", "terra_off", "sol_high", "luna_low"];
const own = (v, k) => Object.hasOwn(v, k);
const bad = () => C.fail("INVALID_PAYLOAD");
function shape(v, keys) {
  C.object(v, keys);
  if (keys.some(k => !own(v, k))) bad();
  return v;
}
function text(v, nullable = false, bytes = MENU_BYTES) {
  if (nullable && v === null) return;
  if (typeof v !== "string" || !v.trim() || v !== v.trim() || Buffer.byteLength(v) > bytes) bad();
}
function hex(v, nullable = false) { if (!(nullable && v === null) && (typeof v !== "string" || !/^[a-f0-9]{64}$/.test(v))) bad(); }
function integer(v, min = 0, max = Number.MAX_SAFE_INTEGER) { if (!Number.isSafeInteger(v) || v < min || v > max) bad(); }
function one(v, values) { if (!values.includes(v)) bad(); }
function array(v) { if (!Array.isArray(v)) bad(); return v; }
function unique(values) { if (new Set(values).size !== values.length) bad(); }
function uuid(v, nullable = false) { if (!(nullable && v === null)) C.uuid(v); }
function decimal(value, scale = 6, digits = 12) {
  if (typeof value !== "string" || !new RegExp(`^(0|[1-9][0-9]{0,${digits - 1}})(\\.[0-9]{1,${scale}})?$`).test(value) ||
      (value.includes(".") && value.endsWith("0"))) bad();
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(scale, "0"));
}
function formatted(coefficient, scale = 6) {
  const raw = coefficient.toString().padStart(scale + 1, "0");
  return scale ? (raw.slice(0, -scale) + "." + raw.slice(-scale)).replace(/\.?0+$/, "") : raw;
}
function money(price, manual = false) {
  if (manual) {
    C.object(price, ["kind", "amount", "confirmed_currency"]);
    if (!own(price, "kind")) bad();
    if (price.kind !== "fixed") {
      one(price.kind, ["none", "unknown"]);
      if ((own(price, "amount") && price.amount !== null) || (own(price, "confirmed_currency") && price.confirmed_currency !== null)) bad();
      return;
    }
  }
  const hasTax = !manual && own(price ?? {}, "tax_basis");
  shape(price, manual ? ["kind", "amount", "confirmed_currency"] :
    ["kind", "amount", "printed_currency", "raw_text", ...(hasTax ? ["tax_basis"] : [])]);
  one(price.kind, manual ? ["none", "unknown", "fixed"] : ["fixed", "unknown", "range", "multiple_specs"]);
  if (price.kind === "fixed") decimal(price.amount); else if (price.amount !== null) bad();
  const currency = manual ? price.confirmed_currency : price.printed_currency;
  text(currency, true, 64);
  if (!manual) text(price.raw_text, true);
  if (hasTax) {
    one(price.tax_basis, TAX_BASES);
    if (price.tax_basis !== "unknown" && (price.kind !== "fixed" || !price.raw_text)) bad();
  }
  if (manual && price.kind !== "fixed" && currency !== null) bad();
}
function provenance(p, image, preset, generation) {
  const located = require("./menu-rules").isV4Bundle(p?.system_prompt_version);
  shape(p, ["image_id", "call_id", "event_seq", "preset_id", "result_generation_id", "prompt_version_id", "system_prompt_version", "readonly_item_digest", "recognition_basis", "independent_image_evidence", ...(located ? ["source_position"] : [])]);
  if (located) { if (!Array.isArray(p.source_position) || p.source_position.length !== 2) bad(); p.source_position.forEach(n => integer(n)); }
  if (p.image_id !== image || p.preset_id !== preset || p.result_generation_id !== generation) bad();
  uuid(p.call_id); integer(p.event_seq, 1); uuid(p.prompt_version_id, true); text(p.system_prompt_version, false, 64);
  hex(p.readonly_item_digest);
  if (p.recognition_basis !== "model_recognized" || p.independent_image_evidence !== "not_verified") bad();
}
function rowID(p) { return C.hash(["menu-model-row-v1", p.image_id, p.preset_id, p.result_generation_id, p.call_id, p.event_seq]); }
function groupID(image, preset, generation, origin) {
  return C.hash(["menu-model-group-v1", image, preset, generation, origin.call_id, origin.event_seq]);
}
function readonlyObject(item) {
  const p = item.provenance;
  return {
    schema: "menu-readonly-item-v1", image_id: p.image_id, preset_id: p.preset_id,
    result_generation_id: p.result_generation_id, group_id: item.group_id,
    original_name: item.original_name, original_spec_text: item.original_spec_text,
    ...(own(item, NOTE_KEY) ? { [NOTE_KEY]: item[NOTE_KEY] } : {}),
    chinese_name: item.chinese_name, chinese_state: item.chinese_state,
    explanation: item.explanation, original_price: item.original_price,
    recognition_basis: p.recognition_basis, independent_image_evidence: p.independent_image_evidence,
    provenance: { call_id: p.call_id, event_seq: p.event_seq, prompt_version_id: p.prompt_version_id, system_prompt_version: p.system_prompt_version },
  };
}
const readonlyDigest = item => C.hash(readonlyObject(item));
function validateItem(item, image, preset, generation) {
  shape(item, ["dish_id", "group_id", "order_key", "original_name", "original_spec_text", "chinese_name", "chinese_state", "explanation", "original_price", "manual_price", "quantity", "provenance", ...(own(item ?? {}, NOTE_KEY) ? [NOTE_KEY] : [])]);
  hex(item.dish_id); hex(item.group_id); integer(item.order_key);
  text(item.original_name); text(item.original_spec_text, true, 1024); text(item.chinese_name, true); text(item.explanation, true);
  one(item.chinese_state, ["known", "unavailable"]);
  if ((item.chinese_state === "unavailable") !== (item.chinese_name === null)) bad();
  money(item.original_price); money(item.manual_price, true); integer(item.quantity, 0, 99);
  provenance(item.provenance, image, preset, generation);
  if (own(item.original_price, "tax_basis") && !usesTaxPrompt(item.provenance.system_prompt_version)) bad();
  if (own(item, NOTE_KEY)) {
    if (item.provenance.system_prompt_version !== NOTES_PROMPT_VERSION || item.original_spec_text === null) bad();
    text(item[NOTE_KEY], false, 1024);
    if (/<[^>]*>/.test(item[NOTE_KEY])) bad();
  }
  if (rowID(item.provenance) !== item.dish_id || readonlyDigest(item) !== item.provenance.readonly_item_digest) bad();
  return item;
}
const descriptionKeys = ["original_description", "chinese_description"];
const usesTaxPrompt = version => version === TAX_PROMPT_VERSION || version === NOTES_PROMPT_VERSION;
const isV2 = version => version === "menu-v2" || version === "menu-system-v2" || usesTaxPrompt(version);
const taxEnabled = req => req.get?.("X-Travels-Menu-Contract") === "menu-v2" && req.get?.(TAX_HEADER) === "1";
const notesEnabled = req => taxEnabled(req) && req.get?.("X-Travels-Menu-Notes") === "1";
const hasTax = menu => menu?.model_results.some(m => m.images.some(i => i.items.some(row => own(row.original_price, "tax_basis")))) ?? false;
const hasNotes = menu => menu?.model_results.some(m => m.images.some(i => i.items.some(row => row.provenance.system_prompt_version === NOTES_PROMPT_VERSION))) ?? false;
function descriptions(value) {
  for (const key of descriptionKeys) { text(value[key], true, 2048); if (typeof value[key] === "string" && /<[^>]*>/.test(value[key])) bad(); }
}
function convert(menu, version, { includeTax = version === "menu-v2", includeNotes = includeTax } = {}) {
  validate(menu); const copy = structuredClone(menu); copy.schema_version = version;
  for (const m of copy.model_results) for (const i of m.images) {
    for (const v of [i.menu_title, ...i.groups].filter(Boolean)) {
      for (const k of descriptionKeys) { if (version === "menu-v2") v[k] ??= null; else delete v[k]; }
    }
    for (const row of i.items) {
      const stripTax = (!includeTax || version === "menu-v1") && own(row.original_price, "tax_basis");
      const stripNotes = (!includeNotes || version === "menu-v1") && row.provenance.system_prompt_version === NOTES_PROMPT_VERSION;
      if (stripTax) delete row.original_price.tax_basis;
      if (stripNotes) {
        delete row[NOTE_KEY];
        // Build 22 permits tax_basis only under the earlier prompt identity.
        row.provenance.system_prompt_version = TAX_PROMPT_VERSION;
      }
      if (stripTax || stripNotes) row.provenance.readonly_item_digest = readonlyDigest(row);
    }
  }
  return validate(copy);
}
function projectResponse(value, req) {
  if (value === null || typeof value !== "object" || value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(v => projectResponse(v, req));
  const copy = Object.fromEntries(Object.entries(value).map(([k,v]) => [k, projectResponse(v,req)]));
  if (requiresPriceScope(copy.menu_snapshot) && !supportsPriceScope(req)) C.fail("CONTRACT_REQUIRED",426);
  if (copy.menu_snapshot?.schema_version === "menu-v5" && capability(req) !== "menu-v5") C.fail("CONTRACT_REQUIRED",426);
  if (copy.menu_snapshot?.schema_version === "menu-v4" && !["menu-v4","menu-v5"].includes(capability(req))) C.fail("CONTRACT_REQUIRED",426);
  if (enabled(req)) {
    if (copy.menu_snapshot && !["menu-v3","menu-v4","menu-v5"].includes(copy.menu_snapshot.schema_version)) C.fail("CONTRACT_REQUIRED", 426);
    if (copy.menu_read_contract) copy.menu_read_contract = capability(req);
    return copy;
  }
  const version = isV2(req.get?.("X-Travels-Menu-Contract")) ? "menu-v2" : "menu-v1";
  if (copy.menu_snapshot?.schema_version === "menu-v2" &&
      (version === "menu-v1" || (!taxEnabled(req) && hasTax(copy.menu_snapshot)) || (!notesEnabled(req) && hasNotes(copy.menu_snapshot)))) {
    copy.menu_snapshot = convert(copy.menu_snapshot, version, { includeTax: taxEnabled(req), includeNotes: notesEnabled(req) });
    copy.menu_digest = C.hash(copy.menu_snapshot); copy.menu_summary = summary(copy.menu_snapshot);
  }
  if (copy.menu_read_contract && version === "menu-v2") copy.menu_read_contract = "menu-v2";
  return copy;
}

const normalizedOriginal = value => value === null ? null : value.normalize("NFC").trim().replace(/\s+/gu, " ");
const ids = list => { unique(array(list)); list.forEach(id => hex(id)); };
function printedText(value, nullable = false, bytes = 2048) {
  text(value, nullable, bytes);
  if (value !== null && /<[^>]*>|[\uD800-\uDFFF]/u.test(value)) bad();
}
function bilingual(value) {
  shape(value, ["original", "chinese"]);
  printedText(value.original, true); printedText(value.chinese, true);
}
function scopeV3(scope) {
  shape(scope, ["kind", "subject_refs", "unresolved_source_refs"]);
  one(scope.kind, ["all_group", "explicit_set", "unknown"]);
  const refs = [...array(scope.subject_refs), ...array(scope.unresolved_source_refs)];
  unique(refs); refs.forEach(ref => printedText(ref, false, 128));
  if (scope.kind === "all_group" && scope.subject_refs.length || scope.kind === "explicit_set" && !scope.subject_refs.length) bad();
}
function factV3(fact) {
  shape(fact, ["fact_ref", "kind", "amount", "printed_currency", "raw_text", "tax_basis", "option_refs", "base_ref"]);
  printedText(fact.fact_ref, false, 128); printedText(fact.raw_text);
  one(fact.kind, ["absolute", "addition", "range", "unknown"]); one(fact.tax_basis, TAX_BASES);
  if (["absolute", "addition"].includes(fact.kind)) decimal(fact.amount);
  else if (fact.amount !== null || fact.tax_basis !== "unknown") bad();
  if (fact.printed_currency !== null && !/^[A-Z]{3}$/.test(fact.printed_currency)) bad();
  unique(array(fact.option_refs)); fact.option_refs.forEach(ref => printedText(ref, false, 128));
  if (fact.kind === "addition") printedText(fact.base_ref, false, 128);
  else if (fact.base_ref !== null) bad();
}
function readonlyDigestV3(item) {
  const { order_key, selections, provenance: { readonly_item_digest, ...source }, ...value } = item;
  return C.hash(["menu-readonly-item-v3", { ...value, provenance: source }]);
}
function contextCoreDigestV3(identity, value, context) {
  const { image_id, preset_id, result_generation_id } = identity;
  const title = own(value, "group_id") || own(value, "original_title")
    ? [value.original_title, value.chinese_title] : [value.original, value.chinese, value.state];
  return C.hash(["menu-context-core-v3", image_id, preset_id, result_generation_id, context.context_id,
    value.origin, title, value.original_description, value.chinese_description, context.clauses]);
}
function presentationDigestV3({ digest, ...payload }) {
  return C.hash(["menu-context-presentation-v3", payload]);
}
const sortID = key => (a, b) => a[key] < b[key] ? -1 : Number(a[key] > b[key]);
function membersDigestV3(items) {
  return C.hash(items.map(i => ({ dish_id: i.dish_id, readonly_item_digest: i.provenance.readonly_item_digest })).sort(sortID("dish_id")));
}
function frontierV3(identity, contexts) {
  const { image_id, preset_id, result_generation_id } = identity;
  const entries = contexts.map(({ context_id, presentation }) => ({
    context_id, revision: presentation.revision, digest: presentation.digest,
  })).sort(sortID("context_id"));
  return { entries, digest: C.hash(["menu-context-frontier-v3", image_id, preset_id, result_generation_id, entries]) };
}
function validateItemV3(item, image, preset, generation, originalHadNoCombinations = false) {
  shape(item, ["dish_id", "group_id", "order_key", "source_ref", "original_name", "chinese_name", "chinese_state",
    "original_spec_text", "chinese_spec_text", "display_note", "explanation", "source_evidence", "group_anchor",
    "ordering", "retry_fingerprint", "provenance", "selections"]);
  hex(item.dish_id); hex(item.group_id); integer(item.order_key); hex(item.retry_fingerprint);
  provenance(item.provenance, image, preset, generation);
  hex(item.provenance.system_prompt_version);
  if (rowID(item.provenance) !== item.dish_id || readonlyDigestV3(item) !== item.provenance.readonly_item_digest) bad();
  printedText(item.source_ref, false, 128); printedText(item.original_name, false, 512); printedText(item.chinese_name, true, 512);
  one(item.chinese_state, ["known", "unavailable"]);
  if ((item.chinese_state === "known") !== (item.chinese_name !== null) ||
      (item.chinese_spec_text !== null && item.original_spec_text === null)) bad();
  for (const key of ["original_spec_text", "chinese_spec_text", "explanation"]) printedText(item[key], true);
  bilingual(item.display_note);
  shape(item.group_anchor, ["core_digest", "initial_display_digest"]);
  hex(item.group_anchor.core_digest); hex(item.group_anchor.initial_display_digest);
  const evidenceIDs = new Set();
  array(item.source_evidence).forEach((evidence, index) => {
    shape(evidence, ["evidence_id", "context_id", "clause_id", "original", "chinese", "scope", "price_facts"]);
    if (C.hash(["menu-evidence-v1", item.dish_id, index]) !== evidence.evidence_id ||
        (evidence.context_id === null) !== (evidence.clause_id === null)) bad();
    evidenceIDs.add(evidence.evidence_id);
    hex(evidence.context_id, true); hex(evidence.clause_id, true);
    printedText(evidence.original); printedText(evidence.chinese, true); scopeV3(evidence.scope);
    unique(array(evidence.price_facts).map(f => f.fact_ref)); evidence.price_facts.forEach(factV3);
  });
  const verifyEvidence = refs => { ids(refs); if (refs.some(id => !evidenceIDs.has(id))) bad(); };
  const { option_groups: groups, combinations, presentation } = shape(item.ordering, ["option_groups", "combinations", "presentation"]);
  if (array(groups).length > 8 || (!array(combinations).length && !require("./menu-rules").isV4Bundle(item.provenance?.system_prompt_version)) || combinations.length > 256) bad();
  const refs = [];
  const axisIDs = groups.map((group, index) => {
    shape(group, ["option_group_id", "source_ref", "original_label", "chinese_label", "source_evidence_ids", "options"]);
    if (group.option_group_id !== C.hash(["menu-option-group-v1", item.dish_id, index]) || !array(group.options).length || group.options.length > 32) bad();
    for (const object of [group, ...group.options]) {
      refs.push(object.source_ref); printedText(object.source_ref, false, 128);
      printedText(object.original_label, false, 512); printedText(object.chinese_label, true, 512); verifyEvidence(object.source_evidence_ids);
      if (!object.source_evidence_ids.length) bad();
    }
    for (const [oi, option] of group.options.entries()) {
      shape(option, ["option_id", "source_ref", "original_label", "chinese_label", "source_evidence_ids"]);
      if (option.option_id !== C.hash(["menu-option-v1", group.option_group_id, oi])) bad();
    }
    return group.option_group_id;
  });
  unique(refs);
  const combos = new Map();
  for (const combo of combinations) {
    shape(combo, ["combination_id", "option_ids", "original_label", "chinese_label", "original_price", "price_evidence_ids"]);
    ids(combo.option_ids);
    if (combo.option_ids.length !== groups.length || combo.option_ids.some((id, i) => !groups[i].options.some(o => o.option_id === id)) ||
        combo.combination_id !== C.hash(["menu-combination-v1", item.dish_id, combo.option_ids]) || combos.has(combo.combination_id)) bad();
    combos.set(combo.combination_id, combo);
    printedText(combo.original_label, !groups.length, 512); printedText(combo.chinese_label, true, 512);
    money(combo.original_price); one(combo.original_price.tax_basis, TAX_BASES);
    if (combo.original_price.printed_currency !== null && !/^[A-Z]{3}$/.test(combo.original_price.printed_currency)) bad();
    printedText(combo.original_price.raw_text, true); verifyEvidence(combo.price_evidence_ids);
    if (combo.original_price.kind === "fixed" && (!combo.price_evidence_ids.length || !combo.original_price.raw_text)) bad();
  }
  shape(presentation, ["default_combination_id", "subtitle_option_group_ids", "price_rows"]);
  const first = C.hash(["menu-combination-v1", item.dish_id, groups.map(g => g.options[0].option_id)]);
  if (presentation.default_combination_id !== (combos.has(first) ? first : null)) bad();
  ids(presentation.subtitle_option_group_ids);
  if (presentation.subtitle_option_group_ids.some(id => !axisIDs.includes(id))) bad();
  const displayed = array(presentation.price_rows).flatMap(row => {
    shape(row, ["combination_ids", "original_label", "chinese_label"]);
    ids(row.combination_ids); if (!row.combination_ids.length) bad();
    printedText(row.original_label, true, 512); printedText(row.chinese_label, true, 512);
    const prices = row.combination_ids.map(id => combos.get(id)?.original_price);
    if (prices.some(p => !p) || new Set(prices.map(p => C.canonical([p.kind, p.amount, p.printed_currency, p.tax_basis]))).size !== 1) bad();
    return row.combination_ids;
  });
  unique(displayed); if (displayed.length !== combos.size) bad();
  let quantity = 0;
  unique(array(item.selections).map(s => s.combination_id));
  for (const selection of item.selections) {
    shape(selection, ["combination_id", "quantity", "manual_price"]);
    const originalOnly = selection.combination_id === null && require("./menu-rules").isV4Bundle(item.provenance.system_prompt_version) &&
      (combos.size === 0 || originalHadNoCombinations);
    if (!originalOnly && !combos.has(selection.combination_id)) bad();
    integer(selection.quantity, 0, 99); quantity += selection.quantity; money(selection.manual_price, true);
    if (selection.quantity === 0 && selection.manual_price.kind === "none") bad();
    if (selection.manual_price.kind === "fixed" && !/^[A-Z]{3}$/.test(selection.manual_price.confirmed_currency ?? "")) bad();
  }
  if (quantity > 99) bad();
}

function validateContextV3(value, identity, items, title) {
  const core = shape(value.context, ["context_id", "clauses", "core_digest", "initial_display_digest", "presentation"]);
  shape(value.origin, ["call_id", "event_seq"]); uuid(value.origin.call_id); integer(value.origin.event_seq, 1);
  const expected = title ? C.hash(["menu-title-context-v1", identity.image_id, identity.preset_id, identity.result_generation_id,
    value.origin.call_id, value.origin.event_seq]) : value.group_id;
  if (core.context_id !== expected || contextCoreDigestV3(identity, value, core) !== core.core_digest) bad();
  hex(core.initial_display_digest);
  const p = shape(core.presentation, ["revision", "previous_digest", "live", "terminal", "decisions", "provenance", "digest"]);
  integer(p.revision); hex(p.previous_digest, p.revision === 0);
  if (presentationDigestV3(p) !== p.digest ||
      (p.revision === 0 && (p.previous_digest !== null || core.initial_display_digest !== p.digest))) bad();
  const source = shape(p.provenance, ["call_id", "event_seq", "system_prompt_version", "core_digest", "retry_baseline_digest"]);
  uuid(source.call_id); integer(source.event_seq, 1); hex(source.system_prompt_version); hex(source.retry_baseline_digest, true);
  if (source.core_digest !== core.core_digest || p.revision === 0 &&
      (source.call_id !== value.origin.call_id || source.event_seq !== value.origin.event_seq || source.retry_baseline_digest !== null)) bad();
  bilingual(p.live); bilingual(p.terminal);
  const members = new Map(items.map(item => [item.dish_id, item]));
  const membership = membersDigestV3(items);
  if (array(p.decisions).length !== array(core.clauses).length) bad();
  const live = [], terminal = [];
  for (const [i, clause] of core.clauses.entries()) {
    shape(clause, ["clause_id", "kind", "original", "chinese", "scope", "price_facts", "option_groups"]);
    one(clause.kind, ["text", "price", "options"]); printedText(clause.original); printedText(clause.chinese, true);
    if (clause.clause_id !== C.hash(["menu-clause-v1", core.context_id, i, clause.original])) bad();
    scopeV3(clause.scope); array(clause.price_facts).forEach(factV3);
    if (clause.kind !== "price" && clause.price_facts.length || clause.kind !== "options" && array(clause.option_groups).length) bad();
    for (const axis of array(clause.option_groups)) {
      shape(axis, ["source_ref", "original_label", "chinese_label", "overrides_ref", "options"]);
      if (axis.overrides_ref !== null || !array(axis.options).length || axis.options.length > 32) bad();
      for (const option of axis.options) shape(option, ["source_ref", "original_label", "chinese_label"]);
      for (const option of [axis, ...axis.options]) {
        printedText(option.source_ref, false, 128); printedText(option.original_label, false, 512); printedText(option.chinese_label, true, 512);
      }
      unique([axis.source_ref, ...axis.options.map(option => option.source_ref)]);
    }
    const d = shape(p.decisions[i], ["clause_id", "state", "targets", "coverage"]);
    if (d.clause_id !== clause.clause_id || clause.kind === "text" && d.state !== "keep") bad();
    one(d.state, ["pending", "keep", "relocated"]);
    const coverage = shape(d.coverage, ["scope_kind", "membership_state", "members_digest", "resolved_count", "unresolved_count", "unrepresented_count", "resolution_digest"]);
    if (coverage.scope_kind !== clause.scope.kind) bad();
    one(coverage.membership_state, ["open", "closed"]);
    if (coverage.membership_state === "closed") {
      if (p.revision === 0 || coverage.scope_kind === "unknown" || coverage.members_digest !== membership) bad();
      hex(coverage.resolution_digest);
      for (const key of ["resolved_count", "unresolved_count", "unrepresented_count"]) integer(coverage[key]);
    } else if ([coverage.members_digest, coverage.resolved_count, coverage.unresolved_count, coverage.unrepresented_count,
      coverage.resolution_digest].some(v => v !== null)) bad();
    if (d.state === "relocated" && (coverage.membership_state !== "closed" || !coverage.resolved_count ||
        coverage.unresolved_count || coverage.unrepresented_count)) bad();
    unique(array(d.targets).map(target => target.dish_id));
    for (const target of d.targets) {
      shape(target, ["dish_id", "combination_ids", "option_group_ids"]);
      ids(target.combination_ids); ids(target.option_group_ids);
      const item = members.get(target.dish_id);
      if (!item || !(target.combination_ids.length || target.option_group_ids.length) ||
          (clause.kind !== "price" && target.combination_ids.length) || (clause.kind !== "options" && target.option_group_ids.length)) bad();
      const evidence = new Set(item.source_evidence.filter(e => e.context_id === core.context_id && e.clause_id === clause.clause_id).map(e => e.evidence_id));
      if (target.combination_ids.some(id => !item.ordering.combinations.some(c => c.combination_id === id && c.price_evidence_ids.some(e => evidence.has(e)))) ||
          target.option_group_ids.some(id => !item.ordering.option_groups.some(g => g.option_group_id === id && g.source_evidence_ids.some(e => evidence.has(e))))) bad();
    }
    if (d.state === "keep") live.push(clause);
    if (d.state !== "relocated") terminal.push(clause);
  }
  const lines = (clauses, key) => clauses.map(c => c[key]).filter(Boolean).join("\n") || null;
  for (const key of ["original", "chinese"]) {
    if (p.live[key] !== lines(live, key) || p.terminal[key] !== lines(terminal, key) ||
        value[key + "_description"] !== lines(core.clauses, key)) bad();
  }
}

function validateImageV3(image, model) {
  const identity = { ...model, image_id: image.image_id };
  const contexts = [];
  for (const evidence of image.currency_evidence) {
    shape(evidence, ["code", "raw_text"]);
    if (typeof evidence.code !== "string" || !/^[A-Z]{3}$/.test(evidence.code)) bad();
    printedText(evidence.raw_text);
  }
  if (image.currency_evidence.length > 32) bad();
  const byGroup = new Map(image.groups.map(g => [g.group_id, []]));
  for (const item of image.items) byGroup.get(item.group_id).push(item);
  for (const group of image.groups) {
    const items = byGroup.get(group.group_id);
    validateContextV3(group, identity, items, false);
    for (const item of items) {
      if (item.group_anchor.core_digest !== group.context.core_digest ||
          item.group_anchor.initial_display_digest !== group.context.initial_display_digest) bad();
    }
    contexts.push(group.context);
  }
  if (image.menu_title) {
    if ((image.menu_title.state === "known") !== (image.menu_title.chinese !== null)) bad();
    printedText(image.menu_title.original, true, 512); printedText(image.menu_title.chinese, true, 512);
    validateContextV3(image.menu_title, identity, image.items, true);
    contexts.push(image.menu_title.context);
  }
  const byContext = new Map(contexts.map(context => [context.context_id, context]));
  for (const item of image.items) for (const evidence of item.source_evidence) {
    if (evidence.context_id === null) continue;
    if (evidence.context_id !== item.group_id && evidence.context_id !== image.menu_title?.context.context_id) bad();
    if (!byContext.get(evidence.context_id)?.clauses.some(clause => clause.clause_id === evidence.clause_id)) bad();
  }
  if (C.canonical(frontierV3(identity, contexts)) !== C.canonical(image.context_frontier)) bad();
}

function validate(menu) {
  if (Buffer.byteLength(C.canonical(menu)) > MENU_BYTES) C.fail("PAYLOAD_TOO_LARGE", 413);
  shape(menu, ["schema_version", "menu_id", "selected_preset_id", "currency", "fx", "sources", "model_results"]);
  if (!["menu-v1", "menu-v2", "menu-v3","menu-v4","menu-v5"].includes(menu.schema_version)) bad();
  const v5 = menu.schema_version==="menu-v5";
  const v3 = v5 || ["menu-v3","menu-v4"].includes(menu.schema_version);
  const v2 = v3 || isV2(menu.schema_version);
  uuid(menu.menu_id);
  if (menu.selected_preset_id !== null) one(menu.selected_preset_id, PRESETS);
  shape(menu.currency, ["code", "origin"]);
  if (menu.currency.code !== null && (typeof menu.currency.code !== "string" || !/^[A-Z]{3}$/.test(menu.currency.code))) bad();
  one(menu.currency.origin, ["unknown", "evidence", "user"]);
  if ((menu.currency.code === null) !== (menu.currency.origin === "unknown")) bad();
  shape(menu.fx, ["state", "snapshot"]);
  one(menu.fx.state, ["not_established", "locked_rate", "locked_missing", "identity_cny"]);
  if (menu.fx.state === "locked_rate") {
    const fx = shape(menu.fx.snapshot, ["base_currency", "quote_currency", "rate", "provider", "method", "quote_date", "fetched_at", "adopted_at"]);
    if (fx.base_currency !== menu.currency.code || fx.quote_currency !== "CNY" || fx.provider !== "frankfurter_v2" || fx.method !== "blended") bad();
    if (!decimal(fx.rate, 18, 18) || fx.rate.replace(".", "").replace(/^0+/, "").length > 18) bad();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fx.quote_date) || new Date(fx.quote_date + "T00:00:00.000Z").toISOString().slice(0, 10) !== fx.quote_date) bad();
    for (const key of ["fetched_at", "adopted_at"]) if (!require("./v14-business-values").utcMillisToSql(fx[key])) bad();
  } else if (menu.fx.snapshot !== null) bad();
  if (menu.fx.state === "identity_cny" && menu.currency.code !== "CNY") bad();
  const sources = array(menu.sources);
  unique(sources.map(s => s.image_id)); unique(sources.map(s => s.original_order));
  let priorOrder = -1;
  for (const s of sources) {
    shape(s, ["image_id", "media_client_id", "media_server_id", "source_kind", "source_sha256", "input_sha256", "normalization_profile", "original_order", "source_unavailable_reason"]);
    uuid(s.image_id); text(s.media_client_id, false, 128); text(s.media_server_id, true, 64);
    one(s.source_kind, ["photo", "live_still"]); hex(s.source_sha256, true); hex(s.input_sha256, true);
    if (s.normalization_profile !== "menu-static-v1") bad();
    integer(s.original_order); if (s.original_order <= priorOrder) bad(); priorOrder = s.original_order;
    text(s.source_unavailable_reason, true, 64);
  }
  const sourceByID = new Map(sources.map(s => [s.image_id, s]));
  const models = array(menu.model_results); unique(models.map(m => m.preset_id));
  const allIDs = [], allGroups = [];
  for (const model of models) {
    shape(model, ["preset_id", "result_generation_id", "images"]);
    one(model.preset_id, PRESETS); uuid(model.result_generation_id);
    unique(array(model.images).map(i => i.image_id));
    for (const image of model.images) {
      if (v5 && own(image,"projection_v5")) {
        const source=sourceByID.get(image.image_id);
        if(!source)bad();
        require("./menu-fact-record").validate(image,{menu_id:menu.menu_id,image_id:image.image_id,preset_id:model.preset_id,result_generation_id:model.result_generation_id,input_sha256:source.input_sha256},menu.currency.code);
        for(const r of image.projection_v5?.data.items??[]) allIDs.push(r.dish_id);
        for(const g of image.projection_v5?.data.groups??[]) allGroups.push(g.group_id);
        continue;
      }
      const imageV4=menu.schema_version==="menu-v4" || (v5 && own(image,"issues"));
      shape(image, ["image_id", "state", "last_call_id", "last_prompt_version_id", "completion_reason", "menu_title", "currency_evidence", "groups", "items", ...(v3 ? ["context_frontier"] : []), ...(imageV4 ? ["issues"] : [])]);
      if (!sourceByID.has(image.image_id)) bad();
      one(image.state, ["unrecognized", "partial", "complete", "complete_empty", "source_unavailable"]);
      uuid(image.last_call_id, true); uuid(image.last_prompt_version_id, true); text(image.completion_reason, true, 64);
      array(image.currency_evidence);
      if (image.menu_title !== null) {
        shape(image.menu_title, ["original", "chinese", "state", ...(v3 ? ["origin", "context"] : ["provenance"]), ...(v2 ? descriptionKeys : [])]);
        if (v2) descriptions(image.menu_title);
        text(image.menu_title.original, true); text(image.menu_title.chinese, true);
        one(image.menu_title.state, ["known", "unavailable"]);
        if (!v3 && (!image.menu_title.provenance || typeof image.menu_title.provenance !== "object" || Array.isArray(image.menu_title.provenance))) bad();
      }
      const groups = array(image.groups); unique(groups.map(g => g.group_id));
      const groupMap = new Map();
      groups.forEach((g, index) => {
        shape(g, ["group_id", "original_title", "chinese_title", "order_key", "origin", ...(v2 ? descriptionKeys : []), ...(v3 ? ["context"] : [])]);
        if (v2) descriptions(g);
        hex(g.group_id); text(g.original_title, true); text(g.chinese_title, true);
        if (g.order_key !== index) bad();
        shape(g.origin, ["call_id", "event_seq"]); uuid(g.origin.call_id); integer(g.origin.event_seq, 1);
        if (groupID(image.image_id, model.preset_id, model.result_generation_id, g.origin) !== g.group_id) bad();
        groupMap.set(g.group_id, { count: 0, order: index }); allGroups.push(g.group_id);
      });
      const patches = require("./menu-issues").orderingPatches(image.issues);
      const items = array(image.items); let previousGroup = -1;
      for (const item of items) {
        if (v3 && (require("./menu-rules").isV4Bundle(item.provenance?.system_prompt_version) !== imageV4)) C.fail("UPGRADE_REQUIRED",426);
        const identity=[image.image_id,model.preset_id,model.result_generation_id];
        const patch = patches.get(item.dish_id);
        (v3 ? validateItemV3 : validateItem)(patch ? {...item,selections:[]} : item,...identity);
        if (patch) {
          const revised={...item,...patch,provenance:{...item.provenance}};
          revised.provenance.readonly_item_digest=readonlyDigestV3(revised);
          validateItemV3(revised,...identity,item.ordering.combinations.length === 0);
        }
        if (!v2 && (own(item.original_price, "tax_basis") || own(item, NOTE_KEY))) bad();
        const group = groupMap.get(item.group_id);
        if (!group || group.order < previousGroup || item.order_key !== group.count++) bad();
        previousGroup = group.order;
        allIDs.push(item.dish_id);
      }
      if (imageV4) {
        unique(array(image.issues).map(issue => issue.issue_id));
        if (image.issues.some(i => !i.resolution) && (image.state !== "partial" || !image.last_call_id)) bad();
        for (const {resolution,...issue} of image.issues) {
          if (issue.target?.affected_combination_ids !== undefined) {
            const row = image.items.find(i => i.dish_id === issue.target.dish_id);
            const ids = issue.target.affected_combination_ids;
            if (!row || (ids !== null && (!Array.isArray(ids) || !ids.every(id => row.ordering.combinations.some(c => c.combination_id === id))))) bad();
          }
          if (resolution !== undefined && (!resolution || resolution.field !== issue.target.field || resolution.readonly_digest !== (image.items.find(i => i.dish_id === issue.target.dish_id)?.provenance.readonly_item_digest ?? null))) bad();
          if (resolution?.field === "item" && !image.items.some(i => i.dish_id === resolution.value && C.canonical(i.provenance.source_position) === C.canonical([issue.target.section,issue.target.index]))) bad();
          require("./menu-issues").validate(issue, {
          menu_id: menu.menu_id, image_id:image.image_id, preset_id:model.preset_id, result_generation_id:model.result_generation_id,
          call_id:issue.provenance?.call_id, system_prompt_version:issue.provenance?.rule_bundle_id});
        }
      }
      if (v3) validateImageV3(image, model);
      if ([...groupMap.values()].some(g => g.count === 0)) bad();
      if (["unrecognized", "complete_empty"].includes(image.state) && items.length) bad();
      if (image.state === "complete" && !items.length) bad();
      if (items.length && (!sourceByID.get(image.image_id).source_sha256 || !sourceByID.get(image.image_id).input_sha256)) bad();
    }
  }
  unique(allIDs); unique(allGroups);
  const itemRows=require("./menu-fact-record").rows;
  const effective = models.some(m => m.images.some(i => itemRows(i).length));
  const selected = models.find(m => m.preset_id === menu.selected_preset_id);
  if (menu.selected_preset_id !== null && !selected) bad();
  if (effective && !selected?.images.some(i => itemRows(i).length || (v5 && i.projection_v5?.data.issues.length) || (i.issues?.length))) bad();
  if (!effective && menu.fx.state !== "not_established") bad();
  return menu;
}
function effectivePrice(item, code, strictManualCurrency = false) {
  if (!code || item.manual_price.kind === "unknown") return null;
  const printed = item.original_price.printed_currency;
  const conflict = /^[A-Z]{3}$/.test(printed ?? "") && printed !== code;
  if (item.manual_price.kind === "fixed") return (conflict || strictManualCurrency) && item.manual_price.confirmed_currency !== code ? null : decimal(item.manual_price.amount);
  return item.original_price.kind === "fixed" && !conflict ? decimal(item.original_price.amount) : null;
}
function estimate(amount, fx) {
  const representable = value => value.replace(".", "").replace(/^0+|0+$/g, "").length <= 38 ? value : null;
  if (fx.state === "identity_cny") return representable(formatted((amount + 5000n) / 10000n, 2));
  if (fx.state !== "locked_rate") return null;
  const rate = fx.snapshot.rate, scale = rate.split(".")[1]?.length ?? 0;
  const product = amount * BigInt(rate.replace(".", ""));
  const divisor = 10n ** BigInt(scale + 4);
  return representable(formatted((product + divisor / 2n) / divisor, 2));
}
function summary(menu) {
  if (menu === null) return null;
  const rows = menu.model_results.find(m => m.preset_id === menu.selected_preset_id)?.images.flatMap(i => {
    if (own(i,"projection_v5")) {
      const selections=new Map(i.selections.map(s=>[s.dish_id,s.values]));
      return require("./menu-fact-record").rows(i).map(row=>({...row,selections:selections.get(row.dish_id)??[]}));
    }
    const issues=require("./menu-issues"), patches=issues.orderingPatches(i.issues);
    return i.items.map(row=>issues.projectOrdering(row,patches.get(row.dish_id)));
  }) ?? [];
  const v3 = ["menu-v3","menu-v4","menu-v5"].includes(menu.schema_version);
  const selected = [];
  let selectedDishCount = 0;
  for (const row of rows) {
    const entries = v3 ? row.selections.filter(s => s.quantity > 0).map(s => ({
      ...s, original_price: s.combination_id === null ? {kind:"unknown", printed_currency:null}
        : row.ordering.combinations.find(c => c.combination_id === s.combination_id).original_price,
    })) : row.quantity > 0 ? [row] : [];
    if (entries.length) selectedDishCount++;
    selected.push(...entries);
  }
  let total = 0n, priced = 0, unpriced = 0;
  for (const item of selected) {
    const price = effectivePrice(item, menu.currency.code, v3);
    if (price === null) unpriced += ["menu-v4","menu-v5"].includes(menu.schema_version) ? item.quantity : 1; else { total += price * BigInt(item.quantity); priced++; }
  }
  const amount = !menu.currency.code || (selected.length && !priced) ? null : formatted(total);
  return {
    snapshot_present: true, has_effective_menu: menu.model_results.some(m => m.images.some(i => require("./menu-fact-record").rows(i).length)),
    current_preset_id: menu.selected_preset_id, known_dish_count: rows.length,
    selected_dish_count: selectedDishCount, selected_quantity: selected.reduce((n, i) => n + i.quantity, 0),
    currency_code: menu.currency.code, priced_total: amount, unpriced_selected_count: unpriced,
    fx_estimate: amount === null ? null : estimate(total, menu.fx), fx_date: menu.fx.state === "locked_rate" ? menu.fx.snapshot.quote_date : null,
  };
}
const capability = req => req.get?.("X-Travels-Menu-Contract") ?? req.headers?.["x-travels-menu-contract"];
const supportsPriceScope = req => capability(req)==="menu-v5" || capability(req) === "menu-v4" &&
  (req.get?.("X-Travels-Menu-Capabilities") ?? req.headers?.["x-travels-menu-capabilities"] ?? "")
    .split(",").some(value => value.trim() === "menu-v4-price-scope");
function requiresPriceScope(snapshot) {
  return snapshot?.schema_version === "menu-v4" && Array.isArray(snapshot.model_results) &&
    snapshot.model_results.some(m => Array.isArray(m?.images) && m.images.some(i => Array.isArray(i?.issues) &&
      i.issues.some(issue => issue?.target && own(issue.target, "affected_combination_ids"))));
}
const enabled = req => ["menu-v3","menu-v4","menu-v5"].includes(capability(req));
const metadata = projection => ({ menu_read_contract: "menu-v3", record_projection: projection });
function writeGate(req) {
  if (requiresPriceScope(req.body?.menu_snapshot) && !supportsPriceScope(req)) C.fail("CONTRACT_REQUIRED",426);
  if (own(req.body ?? {}, "menu_snapshot") && (!enabled(req) || req.body.menu_snapshot !== null && !(req.body.menu_snapshot?.schema_version === "menu-v3" || (req.body.menu_snapshot?.schema_version === "menu-v4" && ["menu-v4","menu-v5"].includes(capability(req))) || (req.body.menu_snapshot?.schema_version === "menu-v5" && capability(req)==="menu-v5")))) C.fail("CONTRACT_REQUIRED", 426);
}
module.exports = { hex, supportsPriceScope, requiresPriceScope, capability, validateContextV3, validateImageV3, printedText, normalizedOriginal, readonlyDigestV3, contextCoreDigestV3, presentationDigestV3, membersDigestV3, frontierV3, validateItemV3,  TAX_PROMPT_VERSION, NOTES_PROMPT_VERSION, NOTE_KEY, TAX_BASES, taxEnabled, notesEnabled, hasTax, hasNotes, usesTaxPrompt, isV2, descriptionKeys, descriptions, convert, projectResponse, effectivePrice, MENU_BYTES, PAGE_BYTES, PRESETS, shape, validate, validateItem, summary, decimal, formatted, money, estimate, rowID, groupID, readonlyObject, readonlyDigest, enabled, metadata, writeGate };
