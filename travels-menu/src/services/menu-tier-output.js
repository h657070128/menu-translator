"use strict";

const C = require("./v15-contract");
const {text} = require("./menu-fact-ordering-live");
const {price, codeFor} = require("./menu-printed-price");
const {FactOutput: QuickReader} = require("./menu-quick-heading-price");
const {FactOutput: AdvancedReader} = require("./menu-facts-output");

function defaultGroupPrice(raw, currency) {
  if (!raw) return null;
  const match = /^(.+?\beach)\s+unless (?:otherwise|individually|separately) (?:priced|marked)[.!]?$/iu.exec(raw);
  if (!match) return null;
  const parsed = price(match[1], currency);
  return parsed.kind === "fixed" && parsed.printed_currency ? match[1] : null;
}

// The parent readers decide precedence, including separately priced dishes and
// sizes. Only their price expression is shortened. Receipts cite the full print.
function tierReader(Base) {
  return class extends Base {
    render(root, gi, group, j, dish, closed, footer, newRow) {
      let normalized = group;
      if (group.zh == null && group.chinese_title == null && typeof group.name_zh === "string")
        normalized = {...normalized, zh: group.name_zh};

      const raw = text(group.price_text);
      const currency = codeFor(typeof root.currency === "string" ? root.currency : "", null);
      const expression = defaultGroupPrice(raw, currency);
      if (expression) {
        const path = ["groups", gi, "price_text"];
        const priceID = value => C.hash(["menu-print-evidence-v5", this.ctx.call_id, path, "price", value, null, null]);
        this.printedPrices ??= new Map();
        this.printedPrices.set(priceID(expression), {id: priceID(raw), raw, expression});
        normalized = {...normalized, price_text: expression};
      }
      return super.render(root, gi, normalized, j, dish, closed, footer, newRow);
    }

    patch(changes, seq) {
      const prices = this.printedPrices;
      if (prices?.size) {
        const originalIDs = ids => ids.map(id => prices.get(id)?.id ?? id);
        changes.evidence = changes.evidence.map(entry => {
          const source = prices.get(entry.evidence_id);
          if (!source) return entry;
          const printed = {...entry, evidence_id: source.id, original: source.raw};
          this.evidence.set(source.id, printed);
          return printed;
        });
        for (const item of changes.items) {
          const combinations = item.ordering.combinations.map(combination => {
            const source = combination.price_evidence_ids.map(id => prices.get(id)).find(Boolean);
            if (!source) return combination;
            const value = combination.original_price;
            return {...combination,
              original_price: value.raw_text === source.expression ? {...value, raw_text: source.raw} : value,
              price_evidence_ids: originalIDs(combination.price_evidence_ids),
              evidence_ids: originalIDs(combination.evidence_ids)};
          });
          item.ordering = {...item.ordering, combinations};
        }
        for (const issue of changes.issues) {
          if (issue.resolution) issue.resolution = {...issue.resolution, evidence_ids: originalIDs(issue.resolution.evidence_ids)};
        }
      }
      return super.patch(changes, seq);
    }
  };
}

module.exports = {QuickOutput: tierReader(QuickReader), AdvancedOutput: tierReader(AdvancedReader)};
