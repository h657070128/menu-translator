"use strict";
const C = require("./v15-contract");
const M = require("./menu-contract");
const {price} = require("./menu-printed-price");

function text(v, limit = 2048) {
  if (typeof v !== "string") return null;
  v = v.trim();
  try {
    M.printedText(v, false, limit);
    return v;
  } catch {
    return null;
  }
}
const unknown = raw =>
    ({kind: "unknown", amount: null, printed_currency: null, raw_text: raw, tax_basis: "unknown"});
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
const known = (x, keys) => object(x) && Object.keys(x).every(k => keys.includes(k));
function terms(value, path) {
  return {value: object(value) ? value : {}, path};
}
function listParts(node, key) {
  const list = node.value[key];
  return Array.isArray(list) ? list.map((v, i) => terms(v, [...node.path, key, i])) : [];
}
// Specific scopes are evaluated in priority order. Contradictory or unreadable
// local terms mask the inherited value, even when they cannot be priced.
function effective(levels, key) {
  for (const level of levels) {
    const sources = level.filter(n => n.value[key] != null);
    if (sources.length) return sources;
  }
  return [];
}
function alternatives(q, minimum = 2) {
  if (!known(q, ["choice", "alternatives", "note"]) || !text(q.choice, 512) || !Array.isArray(q.alternatives) ||
      q.alternatives.length < minimum || q.alternatives.length > 32)
    return null;
  const labels = q.alternatives.map(
      a => typeof a === "string" ?
          {original: text(a, 512), chinese: null} :
          {original: known(a, ["text", "zh"]) ? text(a.text, 512) : null, chinese: text(a?.zh, 512)});
  return labels.every(l => l.original) && new Set(labels.map(l => l.original)).size === labels.length ? labels :
                                                                                                        null;
}
function overlaps(left, right) {
  const key = value => value.normalize("NFKC").toLowerCase();
  const names = new Set(left.flatMap(l => [l.original,l.chinese].filter(Boolean).map(key)));
  return right.some(l => [l.original,l.chinese].some(v => v && names.has(key(v))));
}
function makeOrdering({dish, levels, currency, confirmed, issue, evidence, old, repairPrice, priceLineage, canSelect, hold = {}, retry = false}) {
  const axes = [], dimensions = [];
  const combos = [], groupAxes = new Set();
  function axis(labels, title, path, ref, groupLevel) {
    if (!labels.length || labels.length > 32 || axes.length >= 8 ||
        new Set(labels.map(l => l.original)).size !== labels.length)
      return false;
    const source_ref = C.hash(["axis", path]);
    const previous = old?.option_groups.find(a => a.source_ref === source_ref && a.original_label === title);
    const axisID = previous?.option_group_id ?? C.hash(["menu-option-group-v5", dish, source_ref, title, ref]);
    const opts = labels.map((l, i) => {
      const previousOption = previous?.options.find(o => o.original_label === l.original);
      return {
        option_id: previousOption?.option_id ?? C.hash(["menu-option-v5", axisID, i, l.original, ref]),
        source_ref: C.hash([source_ref, l.original]),
        original_label: l.original,
        chinese_label: l.chinese,
        source_evidence_ids: l.refs ?? [l.ref ?? ref]
      };
    });
    axes.push({
      option_group_id: axisID,
      source_ref,
      original_label: title,
      chinese_label: null,
      source_evidence_ids: [ref],
      options: opts
    });
    if (groupLevel) groupAxes.add(axisID);
    dimensions.push(labels.map((l, i) => ({...l, option: opts[i],
      selectable:l.selectable !== false && canSelect(path,l.original)})));
    return true;
  }
  const own = levels[1][0];  // footer, dish, group, page
  const sizes = own.value.sizes, table = own.value.rows;
  let valid = true;
  // A nearer choice replaces only the same printed dimension. Two different
  // dimensions with overlapping alternatives cannot prove independence.
  const shared = new Map();
  const choiceTerms = levels.flat().filter(n => n.value.choices != null);
  for (const [rank, level] of levels.entries()) {
    for (const node of level.filter(n => n.value.choices != null)) {
      if (!Array.isArray(node.value.choices)) { valid = false; continue; }
      for (const [i, q] of node.value.choices.entries()) {
        const labels = alternatives(q,1), title = text(q?.choice,512), path = [...node.path,"choices",i];
        if (!labels || q.note != null) { valid = false; continue; }
        if (labels.length === 1 && !levels.slice(rank+1).flat().some(n =>
            Array.isArray(n.value.choices) && n.value.choices.some(w => text(w?.choice,512) === title &&
              alternatives(w)?.some(l => l.original === labels[0].original)))) {
          valid = false; continue;
        }
        const prior = shared.get(title);
        if (prior) {
          if (prior.rank === rank && C.canonical(prior.labels) !== C.canonical(labels)) valid = false;
          continue;
        }
        if ([...shared.values()].some(a => a.rank !== rank && overlaps(a.labels, labels))) valid = false;
        shared.set(title, {node, rank, labels, title, path});
      }
    }
  }
  if (sizes != null || table != null) {
    let rows = [];
    if (Array.isArray(sizes) && !table)
      rows = sizes.map((s, i) => ({s, path: [...own.path, "sizes", i]}));
    else if (Array.isArray(table) && !sizes) {
      for (const [i, r] of table.entries()) {
        if (!known(r, ["text", "zh", "cells"]) || !text(r.text, 512) || !Array.isArray(r.cells)) {
          valid = false;
          continue;
        }
        for (const [j, c] of r.cells.entries()) {
          if (!known(c, ["column", "price_text", "note", "note_zh"]) || !text(c.column, 512)) {
            valid = false;
            continue;
          }
          rows.push({
            s: {text: r.text + " / " + c.column, price_text: c.price_text, note: c.note, note_zh: c.note_zh},
            path: [...own.path, "rows", i, "cells", j]
          });
        }
      }
    } else
      valid = false;
    const labels = [];
    for (const {s, path} of rows) {
      if (!known(s, ["text", "zh", "price_text", "note", "note_zh", "choices"]) || !text(s.text, 512)) {
        valid = false;
        continue;
      }
      const original = text(s.text, 512);
      const ref = evidence("size", path, "choices", original, text(s.zh));
      const restrictions = new Map();
      const refs = [ref];
      const note = text(s.note);
      if (note) refs.push(evidence("size", [...path,"note"], "note", note, text(s.note_zh)));
      let variants = [{original, chinese: text(s.zh), source: terms(s, path), ref, refs, extras: [], restrictions}];
      if (s.choices != null) {
        if (!Array.isArray(s.choices) || s.choices.length > 8) {
          valid = false;
          continue;
        }
        for (const [i, q] of s.choices.entries()) {
          const common = shared.get(text(q?.choice)), choices = alternatives(q, common ? 1 : 2);
          if (common && choices && q.note == null) {
            const names = choices.map(c => c.original);
            const existing = restrictions.get(common.title);
            if (!names.every(n => common.labels.some(l => l.original === n) && (!existing || existing.has(n)))) {
              issue("option_groups"); variants = []; break;
            }
            restrictions.set(common.title, new Set(names.filter(name=>canSelect([...path,"choices",i],name))));
            refs.push(evidence("size", [...path,"choices",i], "choices", q.choice, null, choices));
            continue;
          }
          if (choices && !common && [...shared.values()].some(axis => overlaps(choices,axis.labels))) {
            // The printer's labels overlap a broader choice; their independence is unproven.
            issue("option_groups"); variants = []; break;
          }
          if (!choices || q.note != null || variants.length * choices.length > 32) {
            valid = false;
            break;
          }
          const anchor = evidence("size", [...path, "choices", i], "choices", q.choice, null, choices);
          variants = variants.flatMap(
              v => choices.map(c => ({
                                 ...v,
                                 original: v.original + " / " + c.original,
                                 chinese: v.chinese && c.chinese ? v.chinese + " / " + c.chinese : null,
                                 refs: [...(v.refs ?? [ref]), anchor],
                                 selectable: v.selectable !== false && canSelect([...path,"choices",i],c.original),
                                 extras: [...v.extras, c.original]
                               })));
        }
      }
      labels.push(...variants);
    }
    if (labels.length)
      valid = axis(labels, "规格", [...own.path, "sizes"], labels[0].ref, false) && valid;
    else
      valid = false;
  }
  for (const {node, labels, title, path} of shared.values()) {
    const ref = evidence(node.owner, path, "choices", title, null, labels);
    valid = axis(labels, title, path, ref, node.owner === "group") && valid;
  }
  const prices = effective(levels, "price_text");
  // Omitted choices on a later reading supply no evidence that an earlier option disappeared.
  const retainedAxes = retry && old && !choiceTerms.length && sizes == null && table == null && old.option_groups.length;
  if (retainedAxes) {
    const priorGroups = old.option_groups;
    if (!prices.length) return old;
    // Without the old size facts we cannot redistribute a newly read price across sizes.
    if (priorGroups.some(a => a.original_label === "规格")) {
      const priorIDs = old.combinations.filter(c => c.available).map(c => c.combination_id);
      if (priorIDs.length) issue("price_facts", priorIDs);
      return {
        ...old,
        combinations: old.combinations.map(
            c => c.available ?
                {...c, price_status: "disputed", original_price: unknown(c.original_price.raw_text)} :
                c)
      };
    }
    for (const a of priorGroups) {
      axes.push(a);
      if (!old.presentation.subtitle_option_group_ids.includes(a.option_group_id))
        groupAxes.add(a.option_group_id);
      dimensions.push(
          a.options.map(option => ({original: option.original_label, chinese: option.chinese_label, option})));
    }
  }
  function complete(tuple) {
    const size = tuple.find(o => o.source);
    if (size?.restrictions && tuple.some((o,i) => {
      const allowed = size.restrictions.get(axes[i].original_label);
      return allowed && !allowed.has(o.original);
    })) return;
    const sources = size?.source.value.price_text != null && !levels[0].some(n => n.value.price_text != null) ? [size.source] : prices;
    const computed = sources.map(n => {
      const raw = text(n.value.price_text);
      return {p: price(raw, currency), raw, node: n};
    });
    const comparable = p => [p.kind, p.amount, p.printed_currency, p.tax_basis];
    const disputed = computed.length > 1 && new Set(computed.map(({p}) => C.canonical(comparable(p)))).size > 1;
    let auto = computed[0]?.p ?? unknown(null);
    // Embedded economic wording cannot be silently charged as the base price.
    for (const label of tuple.flatMap(x => x.source ? x.extras ?? [] : [x.original])) {
      const raw = label.normalize("NFKC");
      const extra = /^(?:[^()+]+?)\s*(?:\(\s*)?\+\s*([^()]+?)\s*\)?$/u.exec(raw);
      if (extra) {
        const add = price(extra[1], currency ?? auto.printed_currency);
        if (auto.kind === "fixed" && add.kind === "fixed" && auto.printed_currency === add.printed_currency &&
            auto.tax_basis !== "unknown" && auto.tax_basis === add.tax_basis) {
          const sum = M.formatted(M.decimal(auto.amount) + M.decimal(add.amount));
          try {
            M.decimal(sum);
            auto = {...auto, amount: sum};
          } catch {
            auto = unknown(raw);
          }
        } else
          auto = unknown(raw);
      } else if (/[+£€¥$]|\d|surcharge|extra charge/iu.test(raw))
        auto = unknown(raw);
    }
    const ids = tuple.map(x => x.option.option_id);
    const id = C.hash(["menu-combination-v1", dish, ids]);
    const prior = old?.combinations.find(c => c.combination_id === id);
    // Never issue a new purchasable identity for a blocked alternative. The
    // existing retirement path below preserves combinations actually issued earlier.
    if (tuple.some(value=>value.selectable === false) || (retainedAxes && !prior)) return;
    // A newly added independent dimension refines an old variant. Only stable option IDs
    // can carry its previous price scope across the change of combination ID.
    const ancestors = !prior && retry ? old?.combinations.filter(c =>
        c.available && c.option_ids.every(optionID => ids.includes(optionID))) ?? [] : [];
    const source = prior ?? (ancestors.length === 1 ? ancestors[0] : null);
    if (source?.available) priceLineage?.set(id,source.combination_id);
    const malformed = sources.some(n => !text(n.value.price_text));
    if (malformed) issue("price_facts", [id]);
    const repairable = retry && source && repairPrice?.(source.combination_id);
    if (retry && prior && (!computed.length ||
        (!repairable && prior.price_status === "unknown" && !malformed && auto.kind === "fixed"))) {
      combos.push(prior);
      return;
    }
    const contradictory = disputed || (prior?.available === false) ||
        (retry && source?.price_status === "confirmed" && computed.length &&
         C.canonical(comparable(source.original_price)) !== C.canonical(comparable(auto)));
    const preserveUnpriced = retry && !prior && !repairable && old?.combinations.length &&
        (source ? source.price_status === "unknown" :
            !old.combinations.filter(c => c.available).every(c => c.price_status === "confirmed" &&
                C.canonical(comparable(c.original_price)) === C.canonical(comparable(auto))));
    if (preserveUnpriced) auto = unknown(source?.price_status === "unknown" ? source.original_price.raw_text : null);
    // Within a fresh read each render evaluates the accumulated print again.
    // Only a retry imports a price from an independent observation.
    let status = confirmed ? "unknown" : "pending";
    if (auto.kind === "fixed" && (confirmed || !retry || source?.price_status === "confirmed")) status = "confirmed";
    if (contradictory || malformed || retry && source?.price_status === "disputed" && !repairable)
      status = "disputed";
    if (hold.price && status === "confirmed") status = "pending";
    if (status !== "confirmed") auto = unknown(auto.raw_text);
    if (contradictory) issue("price_facts", [id]);
    const evidence_ids = preserveUnpriced ? [] : [...new Set(computed.filter(fact => fact.raw).map(({node, raw}) =>
        evidence(node.owner ?? "size", [...node.path, "price_text"], "price", raw, null)))];
    combos.push({
      combination_id: id,
      option_ids: ids,
      original_label: tuple.map(x => x.original).join(" / ") || null,
      chinese_label: tuple.length && tuple.every(x => x.chinese) ? tuple.map(x => x.chinese).join(" / ") : null,
      original_price: auto,
      price_evidence_ids: evidence_ids,
      evidence_ids,
      price_status: status,
      available: prior?.available !== false
    });
  }
  if (dimensions.reduce((n, v) => n * v.length, 1) > 256) valid = false;
  if (valid && !hold.choices) {
    let tuples = [[]];
    for (const dim of dimensions) tuples = tuples.flatMap(t => dim.map(v => [...t, v]));
    for (const tuple of tuples) complete(tuple);
  } else if (!valid)
    issue("option_groups", null);
  // A shared choice stays only in the heading when changing that axis cannot
  // change the confirmed price, holding all other choices fixed.
  for (const [i, a] of axes.entries()) {
    if (!groupAxes.has(a.option_group_id)) continue;
    const seen = new Map();
    for (const c of combos.filter(c => c.available)) {
      const k = C.canonical(c.option_ids.filter((_, j) => i !== j));
      const price =
          C.canonical([c.original_price.amount, c.original_price.printed_currency, c.original_price.tax_basis]);
      if (c.price_status !== "confirmed" || seen.has(k) && seen.get(k) !== price) {
        groupAxes.delete(a.option_group_id);
        break;
      }
      seen.set(k, price);
    }
  }
  const rows = [];
  const grouped = new Map();
  for (const combo of combos.filter(c => c.available)) {
    const ids = combo.option_ids.filter((_, i) => !groupAxes.has(axes[i].option_group_id));
    const reliable = combo.price_status === "confirmed";
    const k = C.canonical([reliable ? ids : combo.option_ids, combo.original_price, combo.price_status]);
    let row = grouped.get(k);
    if (!row) {
      const opts = axes.flatMap(a => a.options.filter(o => ids.includes(o.option_id)));
      row = {
        combination_ids: [],
        original_label: opts.map(o => o.original_label).join(" / ") || null,
        chinese_label:
            opts.length && opts.every(o => o.chinese_label) ? opts.map(o => o.chinese_label).join(" / ") : null
      };
      grouped.set(k, row);
      rows.push(row);
    }
    row.combination_ids.push(combo.combination_id);
  }
  const current = new Set(combos.map(c => c.combination_id));
  for (const c of old?.combinations ?? [])
    if (!current.has(c.combination_id))
      combos.push({
        ...c,
        available: false,
        price_status: "disputed",
        original_price: unknown(c.original_price.raw_text)
      });
  return {
    option_groups: axes,
    combinations: combos,
    presentation: {
      default_combination_id: combos.find(c => c.available)?.combination_id ?? null,
      subtitle_option_group_ids:
          axes.filter(a => !groupAxes.has(a.option_group_id)).map(a => a.option_group_id),
      price_rows: rows
    }
  };
}
function presentPriceRows(order) {
  const active = order.combinations.filter(c => c.available);
  if (order.presentation.price_rows.length < 2 || active.some(c => c.price_status !== "confirmed")) return order;
  const priceKey = c => JSON.stringify([c.original_price.printed_currency, c.original_price.amount, c.original_price.tax_basis]);
  const equal = active.every(c => priceKey(c) === priceKey(active[0]));
  const axes = order.option_groups;
  // An axis may disappear from the price lines when each of its alternatives
  // has the same price with the other selections held fixed. Sparse tables
  // retain their labels unless every available combination costs the same.
  const keep = axes.map((axis, i) => {
    if (equal) return false;
    const strata = new Map();
    for (const combo of active) {
      const key = JSON.stringify(combo.option_ids.filter((_, index) => index !== i));
      const amounts = strata.get(key) ?? {price:priceKey(combo), options:new Set()};
      if (amounts.price !== priceKey(combo)) return true;
      amounts.options.add(combo.option_ids[i]);
      strata.set(key, amounts);
    }
    return [...strata.values()].some(s => s.options.size !== axis.options.length);
  });
  const rows = new Map();
  for (const combo of active) {
    const ids = combo.option_ids.filter((_, i) => keep[i]);
    const key = JSON.stringify([ids, priceKey(combo)]);
    if (!rows.has(key)) {
      const labels = axes.flatMap(a => a.options.filter(o => ids.includes(o.option_id)));
      rows.set(key, {
        combination_ids: [],
        original_label: labels.map(o => o.original_label).join(" / ") || null,
        chinese_label: labels.length && labels.every(o => o.chinese_label) ? labels.map(o => o.chinese_label).join(" / ") : null
      });
    }
    rows.get(key).combination_ids.push(combo.combination_id);
  }
  return {...order, presentation:{...order.presentation, price_rows:[...rows.values()]}};
}
module.exports = {
  text,
  terms,
  listParts,
  makeOrdering,
  presentPriceRows,
  alternatives
};
