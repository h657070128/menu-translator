"use strict";
const C = require("./v15-contract");

const fields = Object.freeze({
  explanation: ["field", "text"], chinese_name: ["field", "translation"],
  original_spec_text: ["field", "note"], chinese_spec_text: ["field", "translation"],
  price_facts: ["field", "price"], tax_basis: ["field", "tax"],
  combination_rule: ["combination", "options"], option_groups: ["combination", "options"],
  item: ["dish", "identity"], section: ["section", "context"], menu_title: ["image", "context"],
  currency_evidence: ["image", "currency"], stream: ["image", "stream"],
  ...Object.fromEntries(["section","menu_title"].flatMap(owner =>
    ["price","options","note","terms","original","chinese"].map(domain => [owner+"_"+domain,[owner==="section" ? "section" : "image", domain==="original" ? "text" : domain==="chinese" ? "translation" : domain]]))),
});
const codes = ["MISSING_FIELD", "INVALID_VALUE", "INVALID_REFERENCE", "UNREADABLE_OBJECT", "INCOMPLETE_STREAM"];
function check(test) { if (!test) C.fail("MENU_ISSUE_PROOF_MISMATCH", 409); }
function keys(value, expected) {
  check(value && C.canonical(Object.keys(value).sort()) === C.canonical(expected.sort()));
}
function create(ctx, event_seq, field, reason_code, section, index, dish_id = null, affected) {
  const [scope, affected_domain] = fields[field];
  const target = { section, index, dish_id, field };
  if (field === "price_facts" && dish_id && ctx.system_prompt_version === require("./menu-rules").priceScope.id)
    target.affected_combination_ids = affected ?? null;
  const provenance = { call_id: ctx.call_id, rule_bundle_id: ctx.system_prompt_version, event_seq };
  const issue_id = C.hash(["menu-issue-v4", ctx.menu_id, ctx.image_id, ctx.preset_id, ctx.result_generation_id,
    ctx.call_id, target]);
  return { issue_id, scope, target, reason_code, affected_domain, provenance };
}
function validate(issue, ctx) {
  keys(issue, ["issue_id", "scope", "target", "reason_code", "affected_domain", "provenance"]);
  const scoped = issue.target?.field === "price_facts" && issue.target.dish_id && ctx.system_prompt_version === require("./menu-rules").priceScope.id;
  keys(issue.target, ["section", "index", "dish_id", "field", ...(scoped ? ["affected_combination_ids"] : [])]);
  const affected = issue.target.affected_combination_ids;
  if (scoped && affected !== null) check(Array.isArray(affected) && affected.length > 0 &&
    affected.length <= require("./menu-rules").COMBINATIONS && new Set(affected).size === affected.length &&
    affected.every(id => typeof id === "string" && /^[a-f0-9]{64}$/.test(id)));
  keys(issue.provenance, ["call_id", "rule_bundle_id", "event_seq"]);
  const { section, index, dish_id, field } = issue.target;
  const def = Object.hasOwn(fields, field) && fields[field];
  check(def && def[0] === issue.scope && def[1] === issue.affected_domain && codes.includes(issue.reason_code));
  for (const n of [section, index]) check(n === null || (Number.isSafeInteger(n) && n >= 0));
  check((section === null) === (issue.scope === "image"));
  check((index === null) === ["section", "image"].includes(issue.scope));
  check(dish_id === null || (/^[a-f0-9]{64}$/.test(dish_id) && ["field","combination"].includes(issue.scope)));
  const {call_id, rule_bundle_id, event_seq} = issue.provenance;
  C.uuid(call_id); check(/^[a-f0-9]{64}$/.test(rule_bundle_id) && Number.isSafeInteger(event_seq) && event_seq > 0);
  const expected = create(ctx, event_seq, field, issue.reason_code, section, index, dish_id, affected);
  check(C.canonical(issue) === C.canonical(expected));
}
const repairable = ["explanation","chinese_name","chinese_spec_text","original_spec_text"];
const economic = ["price_facts","tax_basis","combination_rule","option_groups"];
function projectOrdering(row, patch) {
  if (!patch) return row;
  return {...row, ordering:patch.ordering, source_evidence:patch.source_evidence};
}
function orderingPatches(issues) {
  const patches = new Map();
  if (issues === undefined) return patches;
  check(Array.isArray(issues));
  for (const issue of issues) {
    check(issue && issue.target && typeof issue.target.field === "string");
    if (!issue.resolution || !economic.includes(issue.target.field)) continue;
    const prev = patches.get(issue.target.dish_id);
    if (prev && C.canonical(prev) !== C.canonical(issue.resolution.value)) check(false);
    patches.set(issue.target.dish_id,issue.resolution.value);
  }
  return patches;
}
const contextField = field => field === "menu_title" || field === "section" || Object.hasOwn(fields,field) && /^(section|menu_title)_/.test(field);
function checkNonRowRepair(field, value) {
  if (field === "item") return check(typeof value === "string" && /^[a-f0-9]{64}$/.test(value));
  if (field === "currency_evidence") {
    check(Array.isArray(value) && value.length && value.length <= 32);
    for (const v of value) { keys(v,["code","raw_text"]); check(/^[A-Z]{3}$/.test(v.code)); require("./menu-contract").printedText(v.raw_text,false,2048); }
  } else if (contextField(field)) {
    const clause = /_(price|options|terms|note)$/.test(field);
    keys(value,clause ? ["original","chinese","clauses_digest"] : ["original","chinese"]);
    if (clause) check(typeof value.clauses_digest === "string" && /^[a-f0-9]{64}$/.test(value.clauses_digest));
    if (field.endsWith("_original")) check(value.original !== null && value.chinese === null);
    else if (field.endsWith("_chinese")) check(value.chinese !== null && value.original === null);
    else check(/_(price|options|terms)$/.test(field) || value.original !== null || value.chinese !== null);
    for (const text of [value.original,value.chinese]) require("./menu-contract").printedText(text,true,2048);
  } else check(field === "stream" && value === true);
}
const nonRowField = f => contextField(f) || ["stream","item","currency_evidence"].includes(f);
function resolutionProof(issue_id, resolution, ctx) {
  keys(resolution,["call_id","rule_bundle_id","event_seq","baseline_digest","readonly_digest","field","value"]);
  if (nonRowField(resolution.field)) {
    check(resolution.readonly_digest === null); checkNonRowRepair(resolution.field,resolution.value);
  } else if (economic.includes(resolution.field)) {
    keys(resolution.value,["ordering","source_evidence"]);
    check(Array.isArray(resolution.value.source_evidence) && Array.isArray(resolution.value.ordering?.combinations));
  } else check(repairable.includes(resolution.field) && typeof resolution.value === "string" && resolution.value.trim() === resolution.value &&
    resolution.value.length > 0 && !/<[^>]*>/.test(resolution.value) && Buffer.byteLength(resolution.value) <= (resolution.field === "chinese_name" ? 512 : 2048));
  check(resolution.call_id === ctx.call_id && resolution.rule_bundle_id === ctx.system_prompt_version);
  check([issue_id,resolution.baseline_digest,...(nonRowField(resolution.field) ? [] : [resolution.readonly_digest])].every(s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s)));
  check(Number.isSafeInteger(resolution.event_seq) && resolution.event_seq > 0);
  return {issue_id,event_seq:resolution.event_seq,digest:C.hash(["menu-issue-repair-v4",ctx.menu_id,ctx.image_id,ctx.preset_id,
    ctx.result_generation_id,ctx.input_sha256,issue_id,resolution])};
}
function proof(issue, ctx) {
  validate(issue, ctx);
  return { issue_id: issue.issue_id, event_seq: issue.provenance.event_seq,
    digest: C.hash(["menu-issue-proof-v4", ctx.input_sha256, issue]) };
}
function merge(obs, receipt, verifyOnly = false, list = "issue_proofs") {
  keys(receipt, ["issue_id", "event_seq", "digest"]);
  check([receipt.issue_id,receipt.digest].every(v => typeof v === "string" && /^[a-f0-9]{64}$/.test(v)) &&
    Number.isSafeInteger(receipt.event_seq) && receipt.event_seq > 0);
  const entries = obs[list] ?? [];
  const old = entries.find(p => p.issue_id === receipt.issue_id);
  if (old) { check(C.canonical(old) === C.canonical(receipt)); return obs; }
  check(!verifyOnly && !obs.relay_terminal && !obs.final_frontier);
  return {...obs, [list]: [...entries,receipt]};
}
module.exports = {create, validate, proof, merge, repairable, economic, contextField, nonRowField, resolutionProof, projectOrdering, orderingPatches};
