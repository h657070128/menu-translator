'use strict';
const base = require('./menu-normalize-v4.3');

// Only a rejected price's actual option references can identify damaged combinations.
// No references on a valid option_refs list means the fact applies across the dish.
function affectedCombinations(ordering, problems) {
  const axes = ordering.option_groups;
  const combos = ordering.combinations;
  const options = new Map(axes.flatMap(axis => axis.options.map(o => [o.source_ref, {id:o.option_id, axis}])));
  const affected = new Set();
  for (const {refs} of problems.filter(p => p.field === 'price_facts')) {
    if (!Array.isArray(refs)) return null;
    const targets = refs.map(ref => options.get(ref));
    if (targets.some(t => !t) || new Set(targets.map(t => t.axis)).size !== targets.length) return null;
    const matches = combos.filter(c => targets.every(t => c.option_ids.includes(t.id)));
    if (!matches.length) return null;
    for (const c of matches) affected.add(c.combination_id);
  }
  return affected.size ? combos.map(c => c.combination_id).filter(id => affected.has(id)) : null;
}
module.exports = {...base, affectedCombinations};
