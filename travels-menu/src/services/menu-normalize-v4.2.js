"use strict";

// Reuse the frozen 4.1 recognition and ordering rules. This revision only
// chooses which of the proven options and prices to repeat on the menu list.
const base = require("./menu-normalize-v4");
const {presentationDigestV3} = require("./menu-contract");

function groupOptionPlacement(axis, index, combinations) {
  const peers = new Map();
  let comparable = true;
  for (const {option_ids, original_price: price} of combinations) {
    // Compare choices with every other choice held constant (size, topping, etc.).
    const otherOptions = option_ids.filter((_, i) => i !== index).join(":");
    if (!peers.has(otherOptions)) peers.set(otherOptions, new Map());
    const amounts = peers.get(otherOptions);
    if (price.kind !== "fixed") {
      comparable = false;
      continue;
    }
    const basis = JSON.stringify([price.printed_currency, price.tax_basis]);
    if (amounts.has(basis) && amounts.get(basis) !== price.amount) return "dish";
    amounts.set(basis, price.amount);
    if (amounts.size > 1) comparable = false;
  }
  if (!comparable || !combinations.length ||
      combinations.length !== peers.size * axis.options.length) return "uncertain";
  return "group";
}

function normalizeItem(...args) {
  const result = base.normalizeItem(...args);
  const {item, resolution} = result;
  const {option_groups, combinations, presentation} = item.ordering;
  const sourceEvidence = new Map(item.source_evidence.map(e => [e.evidence_id, e]));
  const hidden = new Set(), shared = new Set();
  for (const [index, axis] of option_groups.entries()) {
    const evidence = sourceEvidence.get(axis.source_evidence_ids[0]);
    if (!evidence || evidence.context_id !== item.group_id) continue;
    const placement = groupOptionPlacement(axis, index, combinations);
    const fact = resolution.get(evidence.clause_id)?.find(f => f.option_group_id === axis.option_group_id);
    if (!fact) continue;
    fact.groupOptionPlacement = placement;
    shared.add(axis.option_group_id);
    if (placement === "group") hidden.add(index);
  }
  if (!shared.size) return result;

  // Shared axes with different/uncertain prices are named on their price
  // rows. Their full definitions remain available in the order/price sheets.
  presentation.subtitle_option_group_ids = presentation.subtitle_option_group_ids.filter(id => !shared.has(id));
  if (!hidden.size) return result;

  const optionByID = new Map(option_groups.flatMap(g => g.options.map(o => [o.option_id, o])));
  const rows = new Map();
  for (const combo of combinations) {
    const visible = combo.option_ids.filter((_, i) => !hidden.has(i));
    const key = visible.join(":");
    if (!rows.has(key)) {
      const options = visible.map(id => optionByID.get(id));
      rows.set(key, {
        combination_ids: [],
        original_label: options.map(o => o.original_label).join(" / ") || null,
        chinese_label: options.length && options.every(o => o.chinese_label !== null)
          ? options.map(o => o.chinese_label).join(" / ") : null,
      });
    }
    rows.get(key).combination_ids.push(combo.combination_id);
  }
  presentation.price_rows = [...rows.values()];
  return result;
}

function needsHeading(facts) {
  return facts?.some(f => f.state === "unresolved" ||
    (f.groupOptionPlacement && f.groupOptionPlacement !== "dish"));
}

// Only publish a new streaming revision when the next dish actually needs a
// previously deferred heading. Add the instruction together with that dish.
function needsGroupOptionUpdate(owner, candidate) {
  const clauses = owner.value.context.clauses;
  return owner.current.decisions.some((decision, index) =>
    decision.state !== "keep" && clauses[index].kind === "options" &&
    needsHeading(candidate.resolution.get(decision.clause_id)));
}

function present(owner, seq, options = {}) {
  const display = base.present(owner, seq, options);
  const clauses = owner.value.context.clauses;
  if (!owner.value.group_id || !clauses.some(c => c.kind === "options")) return display;
  const live = [], terminal = [];
  for (const [index, decision] of display.decisions.entries()) {
    const clause = clauses[index];
    if (clause.kind === "options") {
      if (owner.members.some(member => needsHeading(member.resolution.get(clause.clause_id)))) decision.state = "keep";
    }
    if (decision.state === "keep") live.push(clause);
    if (decision.state !== "relocated") terminal.push(clause);
  }
  const description = list => ({
    original: list.map(c => c.original).join("\n") || null,
    chinese: list.map(c => c.chinese).filter(Boolean).join("\n") || null,
  });
  display.live = description(live);
  display.terminal = description(terminal);
  display.digest = presentationDigestV3(display);
  return display;
}

module.exports = {...base, normalizeItem, present, needsGroupOptionUpdate};
