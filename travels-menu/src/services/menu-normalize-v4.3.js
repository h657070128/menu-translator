"use strict";

const base = require("./menu-normalize-v4.2");

function projectHeader(raw, title, validators, context) {
  if (!Array.isArray(raw?.clauses)) return base.projectHeader(raw, title, validators, context);
  const clauses = raw.clauses.map(clause => {
    // For a typed price/option clause the opposite list must be empty.
    // Only restore an omitted list when the declared facts are present and
    // the complete clause passes the model schema. An explicit bad value,
    // a mixed clause or a missing fact remains subject to the existing checks.
    const price = clause?.kind === "price";
    if (!price && clause?.kind !== "options") return clause;
    const facts = price ? clause.price_facts : clause.option_groups;
    const emptyKey = price ? "option_groups" : "price_facts";
    if (!Array.isArray(facts) || !facts.length || Object.hasOwn(clause, emptyKey)) return clause;
    const candidate = {...clause, [emptyKey]: []};
    return validators.clause(candidate) ? candidate : clause;
  });
  return base.projectHeader({...raw, clauses}, title, validators, context);
}

module.exports = {...base, projectHeader};
