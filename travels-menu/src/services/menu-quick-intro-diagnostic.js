"use strict";
const {FactOutput: QuickOutput} = require("./menu-quick-output");
const {text} = require("./menu-fact-ordering-live");
const {format} = require("./menu-quick-reading");

const dishFields = new Set(Object.keys(format.json_schema.schema.properties.groups.items.properties.dishes.items.properties));
const introKeys = new Set(["explanation", "description", "introduction", "intro_zh"]);

// Only inspect closed input from the existing parser. Never infer an intro
// from an unknown field or send diagnostic fields in a projection or receipt.
class FactOutput extends QuickOutput {
  render(root, gi, group, j, dish, closed, footer, newRow) {
    if (this.progress && newRow && !this.retry) this.lastIntroRow = {root, gi, j};
    return super.render(root, gi, group, j, dish, closed, footer, newRow);
  }

  introductionCoverage() {
    const whole = this.hasGroups(this.root);
    const last = this.lastIntroRow;
    const groups = whole ? this.root.groups : last?.root.groups;
    const rows = this.projection?.data.items ?? [];
    const counts = {source:whole ? "whole" : last ? "prefix" : "unobserved",
      rows:0, invalid_row:0, missing:0, null:0, blank:0, non_text:0, invalid_text:0, usable:0,
      alternative_key:0, other_text_key:0, matched:0, different:0, no_row:0,
      result_rows:rows.length, result_with_intro:0};
    const byID = new Map();
    for (const row of rows) {
      byID.set(row.dish_id, row);
      if (row.explanation) counts.result_with_intro++;
    }
    if (!groups) return counts;

    for (let gi = 0; gi < groups.length && (whole || gi <= last.gi); gi++) {
      const dishes = groups[gi]?.dishes;
      if (!Array.isArray(dishes)) continue;
      for (let j = 0; j < dishes.length && (whole || gi < last.gi || j <= last.j); j++) {
        const dish = dishes[j];
        counts.rows++;
        if (!dish || typeof dish !== "object" || Array.isArray(dish)) {
          counts.invalid_row++;
          continue;
        }
        const value = dish.intro;
        if (!Object.hasOwn(dish, "intro")) counts.missing++;
        else if (value === null) counts.null++;
        else if (typeof value !== "string") counts.non_text++;
        else if (!value.trim()) counts.blank++;
        else {
          const normalized = text(value);
          if (normalized !== null) {
            counts.usable++;
            const identity = this.dishIDs.get(gi + "/" + j);
            const row = byID.get(identity?.dish_id);
            if (!row) counts.no_row++;
            else if (row.explanation === normalized) counts.matched++;
            else counts.different++;
            continue;
          }
          counts.invalid_text++;
        }
        // Presence is observable; the meaning of another field is not.
        const extra = Object.keys(dish).filter(k => !dishFields.has(k) && typeof dish[k] === "string" && dish[k].trim());
        if (extra.some(k => introKeys.has(k))) counts.alternative_key++;
        if (extra.some(k => !introKeys.has(k))) counts.other_text_key++;
      }
    }
    return counts;
  }
}

module.exports = {FactOutput};
