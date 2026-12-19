"use strict";

const C = require("./v15-contract");
const M = require("./menu-contract");
const R = require("./menu-rules");
const hash = C.hash;
const bad = () => C.fail("INVALID_MENU_V3_FACTS");
// A closed classification for operational diagnostics. Never attach model values.
function badItem(reason) {
  const error = new Error("INVALID_MENU_V3_FACTS");
  Object.assign(error, { error_code: error.message, statusCode: 400, itemFactReason: reason });
  throw error;
}
const reference = value => clean(value, false, 128);
const copy = structuredClone;

function clean(value, optional = false, max = 2048) {
  if (optional && value === null) return;
  try { M.printedText(value, false, max); }
  catch (error) { error.itemFactReason = "PRINTED_TEXT"; throw error; }
}

function distinct(values, reason = "DUPLICATE_FACT_REFERENCE") {
  if (new Set(values).size !== values.length) badItem(reason);
}

function validateScope(scope) {
  distinct([...scope.subject_refs, ...scope.unresolved_source_refs]);
  [...scope.subject_refs, ...scope.unresolved_source_refs].forEach(reference);
  if (scope.kind === "all_group" && scope.subject_refs.length) bad();
  if (scope.kind === "explicit_set" && !scope.subject_refs.length) bad();
}

function validateFacts(facts) {
  distinct(facts.map(f => f.fact_ref));
  for (const fact of facts) {
    reference(fact.fact_ref);
    clean(fact.raw_text);
    distinct(fact.option_refs);
    fact.option_refs.forEach(reference);
    const priced = ["absolute", "addition"].includes(fact.kind);
    if (priced) {
      try { M.decimal(fact.amount); }
      catch (error) { error.itemFactReason = "PRICE_AMOUNT"; throw error; }
    } else if (fact.amount !== null || fact.tax_basis !== "unknown") badItem("PRICE_KIND");
    if (fact.kind === "addition") reference(fact.base_ref);
    else if (fact.base_ref !== null) badItem("SURCHARGE_BASE");
  }
}

function validateOptions(groups) {
  distinct(groups.flatMap(group => [group.source_ref, ...group.options.map(o => o.source_ref)]), "DUPLICATE_OPTION_REFERENCE");
  for (const group of groups) {
    reference(group.source_ref);
    if (group.overrides_ref !== null) reference(group.overrides_ref);
    for (const option of [group, ...group.options]) {
      reference(option.source_ref);
      clean(option.original_label, false, 512);
      clean(option.chinese_label, true, 512);
    }
  }
}

function descriptions(clauses) {
  return {
    original: clauses.map(c => c.original).join("\n") || null,
    chinese: clauses.map(c => c.chinese).filter(Boolean).join("\n") || null,
  };
}

function contextCheck(reason, validate, ...args) {
  try { validate(...args); }
  catch (error) { error.contextFactReason = reason; throw error; }
}

function createContext(context, source, seq, groupOrder = null) {
  const { image_id, preset_id, result_generation_id, call_id } = context;
  const origin = { call_id, event_seq: seq };
  const isTitle = groupOrder === null;
  const id = isTitle ? hash(["menu-title-context-v1", image_id, preset_id, result_generation_id, call_id, seq])
    : M.groupID(image_id, preset_id, result_generation_id, origin);
  const title = isTitle ? { original: source.original, chinese: source.chinese, state: source.state }
    : { original_title: source.original_title, chinese_title: source.chinese_title };
  for (const value of Object.values(title)) contextCheck("TITLE_TEXT", clean, value, true, 512);
  // Apply to the canonical copy before hashing. The raw model object remains
  // intact for the final JSON comparison and takes this same path on replay.
  if (isTitle && title.state === "known" && title.chinese === null) title.state = "unavailable";
  if (isTitle && (title.state === "known") !== (title.chinese !== null)) contextCheck("TITLE_TRANSLATION_STATE", bad);
  contextCheck("TITLE_REFERENCE", distinct, source.clauses.map(c => c.clause_ref));
  const clauses = source.clauses.map(({ clause_ref, ...clause }, index) => {
    contextCheck("TITLE_REFERENCE", reference, clause_ref);
    contextCheck("TITLE_TEXT", clean, clause.original);
    contextCheck("TITLE_TEXT", clean, clause.chinese, true);
    contextCheck("TITLE_SCOPE", validateScope, clause.scope);
    contextCheck("TITLE_PRICE_FACT", validateFacts, clause.price_facts);
    contextCheck("TITLE_OPTIONS", validateOptions, clause.option_groups);
    if (clause.kind !== "price" && clause.price_facts.length) contextCheck("TITLE_PRICE_FACT", bad);
    if (clause.kind !== "options" && clause.option_groups.length ||
        clause.option_groups.some(g => g.overrides_ref !== null)) contextCheck("TITLE_OPTIONS", bad);
    return { clause_id: hash(["menu-clause-v1", id, index, clause.original]), ...copy(clause) };
  });
  const full = descriptions(clauses);
  contextCheck("TITLE_TEXT", clean, full.original, true);
  contextCheck("TITLE_TEXT", clean, full.chinese, true);
  const base = { ...title, original_description: full.original, chinese_description: full.chinese, origin };
  const core = { context_id: id, clauses };
  core.core_digest = M.contextCoreDigestV3(context, base, core);
  const value = { ...(isTitle ? {} : { group_id: id, order_key: groupOrder }), ...base, context: core };
  return { context, value, modelClauses: source.clauses, members: [] };
}

function applicability(clause, application, dishRef) {
  const { kind, subject_refs, unresolved_source_refs } = clause.scope;
  const explicit = application?.state ?? null;
  if (explicit === "unknown" || unresolved_source_refs.includes(dishRef)) return "unresolved";
  if (kind === "all_group" || subject_refs.includes(dishRef)) return explicit === "not_applies" ? "excluded" : "applies";
  if (explicit === "applies") return kind === "explicit_set" ? "unresolved" : "applies";
  if (explicit === "not_applies" || (kind === "explicit_set" && !unresolved_source_refs.length)) return "excluded";
  return "unresolved";
}

function tuples(rule, axes) {
  if (rule.kind === "cartesian") {
    if (rule.tuples.length || axes.reduce((n, axis) => n * axis.options.length, 1) > R.COMBINATIONS) badItem("COMBINATION_RULE");
    return axes.reduce((prefixes, axis) => prefixes.flatMap(t => axis.options.map(o => [...t, o.source_ref])), [[]]);
  }
  distinct(rule.tuples.map(C.canonical), "COMBINATION_RULE");
  if (!rule.tuples.length || rule.tuples.some(t => t.length !== axes.length ||
      t.some((ref, i) => !axes[i].options.some(o => o.source_ref === ref)))) badItem("COMBINATION_RULE");
  return rule.tuples;
}

function priceFactsFor(tuple, records) {
  const applies = record => record.fact.option_refs.every(ref => tuple.includes(ref));
  return records.filter(applies);
}

function priceFor(tuple, records) {
  const matching = priceFactsFor(tuple, records);
  const rank = record => (record.level === "item" ? 4 : record.level === "group" ? 2 : 0) + Number(record.fact.option_refs.length > 0);
  const highest = matching.reduce((n, record) => Math.max(n, rank(record)), -1);
  const scoped = matching.filter(r => rank(r) === highest);
  const unknown = () => ({
    kind: scoped.length && scoped.every(r => r.fact.kind === "range") ? "range" : "unknown",
    amount: null, printed_currency: null, raw_text: scoped.map(r => r.fact.raw_text).join(" / ") || null,
    tax_basis: "unknown",
  });
  const allEvidence = new Set(scoped.map(r => r.evidenceId));
  const candidates = scoped.map(record => {
    const f = record.fact;
    if (f.kind === "absolute") {
      // An applicable printed surcharge consumes its base for this tuple.
      if (scoped.some(r => r.fact.kind === "addition" && r.fact.base_ref === f.fact_ref)) return { consumed: true };
      return { amount: f.amount, code: f.printed_currency, tax: f.tax_basis };
    }
    if (f.kind !== "addition") return null;
    const base = matching.find(r => r.fact.fact_ref === f.base_ref);
    if (!base || base.fact.kind !== "absolute" || base.fact.tax_basis === "unknown" ||
        base.fact.tax_basis !== f.tax_basis || base.fact.printed_currency !== f.printed_currency) return null;
    allEvidence.add(base.evidenceId);
    const amount = M.formatted(M.decimal(f.amount) + M.decimal(base.fact.amount));
    if (!/^(0|[1-9][0-9]{0,11})(\.[0-9]{0,5}[1-9])?$/.test(amount)) return null;
    return { amount, code: f.printed_currency, tax: f.tax_basis };
  }).filter(candidate => !candidate?.consumed);
  const code = new Set(matching.filter(r => allEvidence.has(r.evidenceId)).map(r => r.fact.printed_currency).filter(Boolean));
  const evidence = [...allEvidence];
  if (!candidates.length || candidates.includes(null) || code.size > 1) return { price: unknown(), evidence, scoped };
  const after = candidates.filter(c => c.tax === "after");
  const eligible = after.length && candidates.every(c => c.tax !== "unknown") ? after : candidates;
  if (new Set(eligible.map(c => c.amount)).size !== 1 ||
      (after.length && new Set(candidates.filter(c => c.tax === "before").map(c => c.amount)).size > 1)) {
    return { price: unknown(), evidence, scoped };
  }
  const raw = [...new Set(matching.filter(r => allEvidence.has(r.evidenceId)).map(r => r.fact.raw_text))].join(" / ");
  clean(raw);
  return { price: { kind: "fixed", amount: eligible[0].amount, printed_currency: [...code][0] ?? null,
    raw_text: raw, tax_basis: new Set(eligible.map(c => c.tax)).size === 1 ? eligible[0].tax : "unknown" }, evidence, scoped };
}

function normalizeItem(context, row, group, title, seq, order) {
  reference(row.source_ref);
  clean(row.original_name, false, 512);
  clean(row.chinese_name, true, 512);
  clean(row.original_spec_text, true);
  clean(row.chinese_spec_text, true);
  clean(row.explanation, true);
  if ((row.chinese_state === "known") !== (row.chinese_name !== null) || (row.chinese_spec_text !== null && !row.original_spec_text)) badItem("TRANSLATION_STATE");
  validateFacts(row.price_facts);
  validateOptions(row.option_groups);

  const provenance = { ...context, event_seq: seq, recognition_basis: "model_recognized", independent_image_evidence: "not_verified" };
  const dish_id = M.rowID(provenance);
  const source_evidence = [];
  const addEvidence = (context_id, clause_id, original, chinese, scope, price_facts) => {
    const evidence_id = hash(["menu-evidence-v1", dish_id, source_evidence.length]);
    source_evidence.push({ evidence_id, context_id, clause_id, original, chinese, scope, price_facts });
    return evidence_id;
  };
  const axes = [], records = [], clauses = [], applications = new Map();
  for (const application of row.shared_applications) {
    reference(application.clause_ref);
    clean(application.raw_text, true);
    if (applications.has(application.clause_ref) || (application.state !== "unknown" && application.raw_text === null)) badItem("CLAUSE_APPLICATION");
    applications.set(application.clause_ref, application);
  }
  for (const [level, owner] of [["title", title], ["group", group]]) {
    if (!owner) continue;
    for (const [i, clause] of owner.value.context.clauses.entries()) {
      const modelRef = owner.modelClauses[i].clause_ref;
      const application = applications.get(modelRef);
      applications.delete(modelRef);
      if (clause.kind === "text") {
        if (!application) continue;
        // A dish can repeat an already applicable printed note. Keep the note in
        // its original place and bind its per-dish evidence without affecting orders.
        const { kind, subject_refs, unresolved_source_refs } = clause.scope;
        if (application.state !== "applies" || application.raw_text !== clause.original ||
            unresolved_source_refs.includes(row.source_ref) ||
            !(kind === "all_group" || (kind === "explicit_set" && subject_refs.includes(row.source_ref)))) {
          badItem("TEXT_APPLICATION");
        }
        addEvidence(owner.value.context.context_id, clause.clause_id, clause.original, clause.chinese,
          { kind: "explicit_set", subject_refs: [row.source_ref], unresolved_source_refs: [] }, []);
        continue;
      }
      const state = applicability(clause, application, row.source_ref);
      const entry = { clause, state, evidenceId: null };
      clauses.push(entry);
      if (state !== "applies") continue;
      const printed = application?.raw_text && !clause.original.includes(application.raw_text)
        ? clause.original + "\n" + application.raw_text : clause.original;
      clean(printed);
      const evidenceId = addEvidence(owner.value.context.context_id, clause.clause_id, printed, clause.chinese,
        { kind: "explicit_set", subject_refs: [row.source_ref], unresolved_source_refs: [] }, clause.price_facts);
      entry.evidenceId = evidenceId;
      axes.push(...clause.option_groups.map(source => ({ ...source, evidenceId, printed: clause.original })));
      records.push(...clause.price_facts.map(fact => ({ fact, level, evidenceId })));
    }
  }
  if (applications.size) badItem("CLAUSE_REFERENCE");

  const replacedOptions = new Set();
  const overriddenAxes = new Map();
  for (const axis of row.option_groups) {
    const evidenceId = addEvidence(null, null, axis.original_label, axis.chinese_label,
      { kind: "explicit_set", subject_refs: [row.source_ref], unresolved_source_refs: [] }, []);
    if (axis.overrides_ref === null) axes.push({ ...axis, evidenceId, printed: axis.original_label });
    else {
      const index = axes.findIndex(a => a.source_ref === axis.overrides_ref);
      if (index < 0 || overriddenAxes.has(axis.overrides_ref) || axes[index].overrides_ref !== null) badItem("OPTION_OVERRIDE");
      const previous = axes[index];
      previous.options.forEach(o => replacedOptions.add(o.source_ref));
      overriddenAxes.set(axis.overrides_ref, { evidenceId: previous.evidenceId, ref: axis.source_ref });
      axes[index] = { ...axis, evidenceId, printed: axis.original_label };
    }
  }
  if (axes.length > R.DIMENSIONS) badItem("OPTION_DIMENSIONS");
  validateOptions(axes);
  const positions = new Map(axes.flatMap((axis, ai) => axis.options.map((o, oi) => [o.source_ref, [ai, oi]])));
  if (row.price_facts.length) {
    const original = [...new Set(row.price_facts.map(f => f.raw_text))].join(" / ");
    clean(original);
    const evidenceId = addEvidence(null, null, original, null,
      { kind: "explicit_set", subject_refs: [row.source_ref], unresolved_source_refs: [] }, row.price_facts);
    records.push(...row.price_facts.map(fact => ({ fact, level: "item", evidenceId })));
  }
  const byFact = new Map(records.map(r => [r.fact.fact_ref, r]));
  distinct(records.map(r => r.fact.fact_ref));
  for (const { fact, level } of records) {
    if (fact.option_refs.some(ref => !positions.has(ref) && (level === "item" || !replacedOptions.has(ref))) ||
        new Set(fact.option_refs.filter(ref => positions.has(ref)).map(ref => positions.get(ref)[0])).size !== fact.option_refs.filter(ref => positions.has(ref)).length) badItem("PRICE_OPTION_REFERENCE");
    if (fact.kind === "addition" && byFact.get(fact.base_ref)?.fact.kind !== "absolute") badItem("SURCHARGE_BASE");
  }

  const option_groups = axes.map((axis, ai) => {
    const option_group_id = hash(["menu-option-group-v1", dish_id, ai]);
    return {
      option_group_id, source_ref: axis.source_ref, original_label: axis.original_label, chinese_label: axis.chinese_label,
      source_evidence_ids: [axis.evidenceId],
      options: axis.options.map((o, oi) => ({
        option_id: hash(["menu-option-v1", option_group_id, oi]), source_ref: o.source_ref,
        original_label: o.original_label, chinese_label: o.chinese_label, source_evidence_ids: [axis.evidenceId],
      })),
    };
  });
  const first = axes.map(axis => axis.options[0].source_ref);
  const meaning = tuples(row.combination_rule, axes).map(tuple => {
    const governing = priceFor(tuple, records);
    const options = tuple.map((ref, i) => option_groups[i].options[positions.get(ref)[1]]);
    const ids = options.map(o => o.option_id);
    return { tuple, governing, value: {
      combination_id: hash(["menu-combination-v1", dish_id, ids]), option_ids: ids,
      original_label: options.map(o => o.original_label).join(" / ") || null,
      chinese_label: options.length > 0 && options.every(o => o.chinese_label !== null) ? options.map(o => o.chinese_label).join(" / ") : null,
      original_price: governing.price, price_evidence_ids: governing.evidence,
    } };
  });
  const combinations = meaning.map(m => m.value);
  const position = refs => refs.map(ref => positions.get(ref)).sort((a, b) => a[0] - b[0]);
  const facts = (fact, level) => [fact.kind, fact.amount, fact.printed_currency, fact.tax_basis, M.normalizedOriginal(fact.raw_text), level, position(fact.option_refs)];
  const retryTuples = meaning.map(m => {
    const price = m.value.original_price;
    return [position(m.tuple), price.kind, price.amount, price.printed_currency, price.tax_basis,
      priceFactsFor(m.tuple, records).map(({ fact, level }) => [
        ...facts(fact, level), fact.base_ref === null ? null : facts(byFact.get(fact.base_ref).fact, byFact.get(fact.base_ref).level),
      ])];
  });
  // A whole note can be redundant when the same printed fragment is already
  // represented by options or a fixed price. Mixed notes keep their wording.
  const represented = new Set(axes.map(axis => axis.printed));
  for (const { governing } of meaning) if (governing.price.kind === "fixed") {
    for (const { fact } of governing.scoped) represented.add(fact.raw_text);
  }
  const duplicateNote = row.original_spec_text !== null && represented.has(row.original_spec_text);
  const item = {
    dish_id, group_id: group.value.group_id, order_key: order, source_ref: row.source_ref,
    original_name: row.original_name, chinese_name: row.chinese_name, chinese_state: row.chinese_state,
    original_spec_text: row.original_spec_text, chinese_spec_text: row.chinese_spec_text, explanation: row.explanation,
    display_note: { original: duplicateNote ? null : row.original_spec_text, chinese: duplicateNote ? null : row.chinese_spec_text },
    source_evidence, group_anchor: { core_digest: group.value.context.core_digest, initial_display_digest: null },
    ordering: { option_groups, combinations, presentation: {
      default_combination_id: meaning.find(m => C.canonical(m.tuple) === C.canonical(first))?.value.combination_id ?? null,
      subtitle_option_group_ids: option_groups.map(axis => axis.option_group_id),
      price_rows: combinations.map(c => ({ combination_ids: [c.combination_id], original_label: c.original_label, chinese_label: c.chinese_label })),
    } },
    retry_fingerprint: hash(["menu-retry-content-v3", M.normalizedOriginal(row.original_name), M.normalizedOriginal(group.value.original_title),
      M.normalizedOriginal(row.original_spec_text), axes.map(a => [M.normalizedOriginal(a.original_label), a.options.map(o => M.normalizedOriginal(o.original_label))]), retryTuples]),
    provenance,
  };
  const resolution = new Map(clauses.map(({ clause, state, evidenceId }) => {
    if (state !== "applies") return [clause.clause_id, [{ state }]];
    if (clause.kind === "options") return [clause.clause_id, clause.option_groups.map(a => {
      const axis = option_groups.find(o => o.source_ref === a.source_ref && o.source_evidence_ids.includes(evidenceId));
      if (axis) return { state: "applied", option_group_id: axis.option_group_id };
      const override = overriddenAxes.get(a.source_ref);
      return { state: override?.evidenceId === evidenceId ? "independent_override" : "unresolved" };
    })];
    return [clause.clause_id, meaning.map(({ tuple, value, governing }) => {
      const affects = clause.price_facts.some(f => f.option_refs.every(ref => tuple.includes(ref)));
      if (!affects) return { state: "excluded" };
      if (governing.price.kind !== "fixed") return { state: "unresolved" };
      if (governing.evidence.includes(evidenceId)) return { state: "applied", combination_id: value.combination_id };
      const priority = governing.scoped.some(r => r.level === "item" || (r.level === "group" && title?.value.context.context_id === source_evidence.find(e => e.evidence_id === evidenceId)?.context_id));
      return { state: priority ? "independent_override" : "unresolved" };
    })];
  }));
  return { item, resolution };
}

function present(owner, seq, { closed = false, previous = null, baseline = null, reopen = false, hold = false } = {}) {
  const { context, value, members } = owner;
  const core = value.context, live = [], terminal = [], decisions = [];
  const known = new Set(members.map(member => member.sourceRef ?? member.item.source_ref));
  for (const clause of core.clauses) {
    const { kind, scope, clause_id } = clause;
    const membership = members.map(({ item, resolution }) => ({ dish_id: item.dish_id,
      facts: resolution.get(clause_id) || [{ state: "unresolved" }] }));
    const targets = membership.flatMap(({ dish_id, facts }) => {
      const combination_ids = facts.flatMap(f => f.combination_id ? [f.combination_id] : []);
      const option_group_ids = facts.flatMap(f => f.option_group_id ? [f.option_group_id] : []);
      return combination_ids.length || option_group_ids.length ? [{ dish_id, combination_ids, option_group_ids }] : [];
    });
    const unrepresented = [...new Set([...scope.subject_refs.filter(ref => !known.has(ref)), ...scope.unresolved_source_refs])];
    const facts = membership.flatMap(member => member.facts);
    const canClose = closed && !reopen && scope.kind !== "unknown";
    const coverage = { scope_kind: scope.kind, membership_state: canClose ? "closed" : "open",
      members_digest: canClose ? M.membersDigestV3(members.map(m => m.item)) : null,
      resolved_count: canClose ? facts.filter(f => f.state !== "unresolved").length : null,
      unresolved_count: canClose ? facts.filter(f => f.state === "unresolved").length : null,
      unrepresented_count: canClose ? unrepresented.length : null,
      resolution_digest: canClose ? hash(["menu-context-resolution-v3", core.context_id, clause, membership, unrepresented]) : null,
    };
    const applied = targets.length > 0 || facts.some(f => f.state === "independent_override");
    const oldDecision = previous?.decisions.find(d => d.clause_id === clause_id);
    const kept = baseline && oldDecision && oldDecision.state !== "relocated";
    const state = kind === "text" || kept ? "keep"
      : !closed ? "pending" : canClose && !hold && applied && !coverage.unresolved_count && !coverage.unrepresented_count ? "relocated" : "keep";
    if (state === "keep") live.push(clause);
    if (state !== "relocated") terminal.push(clause);
    decisions.push({ clause_id, state, targets, coverage });
  }
  const result = { revision: previous ? previous.revision + 1 : 0, previous_digest: previous?.digest ?? null,
    live: descriptions(live), terminal: descriptions(terminal), decisions,
    provenance: { call_id: context.call_id, event_seq: seq, system_prompt_version: context.system_prompt_version,
      core_digest: core.core_digest, retry_baseline_digest: baseline } };
  return { ...result, digest: M.presentationDigestV3(result) };
}

module.exports = { createContext, normalizeItem, present };
