"use strict";

const UZS_WORD = /so['’ʻʼ`]?m|сўм|сум|\buzs\b|\bsom\b/iu;
const UNIT = /(?:\/|\bper\b|\beach\b|每)\s*(?:kg|g|公斤|千克|克|100\s*g)/iu;
const RANGE = /[-–—~～至到]/u;

function numbersIn(text) {
  return [...text.matchAll(/\d{1,3}(?:\.\d{3})+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+/gu)].map((match) => ({
    raw: match[0],
    value: match[0].replace(/[ \u00a0\u202f.]/g, "").replace(/^0+(?=\d)/u, ""),
    index: match.index,
  }));
}

const WEIGHT_PRICE = /^(\d+(?:[.,]\d+)?)\s*(?:kg|кг|gr|гр|g|г|公斤|千克|克)\s+(\d{1,3}(?:\.\d{3})+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)\s+(?:so['’ʻʼ`]?m|сўм|сум|uzs|som)\s*$/iu;

function classify(raw) {
  if (typeof raw !== "string" || !UZS_WORD.test(raw)) return null;
  const nums = numbersIn(raw);
  if (nums.length >= 2 && RANGE.test(raw.slice(nums[0].index, nums[1].index))) return { kind: "range" };
  if (UNIT.test(raw)) return { kind: "conditional" };
  const weighted = raw.match(WEIGHT_PRICE);
  if (weighted) return { kind: "fixed", amount: weighted[2].replace(/[ \u00a0\u202f.]/g, "").replace(/^0+(?=\d)/u, "") };
  if (nums.length !== 1) return { kind: "unknown" };
  return { kind: "fixed", amount: nums[0].value };
}

const OTHER_CURRENCY = /[£$€¥円元]|GBP|USD|EUR|JPY|CNY|RMB/iu;

function bareThousands(raw) {
  const text = String(raw).trim();
  if (!/^\d{1,3}(?:(?:\.|[ \u00a0\u202f])\d{3})+$/u.test(text)) return null;
  return { kind: "fixed", amount: text.replace(/[ \u00a0\u202f.]/g, "").replace(/^0+(?=\d)/u, "") };
}

function amountInText(text) {
  if (typeof text !== "string" || OTHER_CURRENCY.test(text)) return null;
  const parsed = classify(text) || bareThousands(text.trim());
  if (parsed?.kind === "fixed") return parsed.amount;
  if (parsed) return null;
  const tail = text.match(/(?:^|\s)(\d{1,3}(?:(?:\.|[ \u00a0\u202f])\d{3})+)\s*$/u);
  if (!tail) return null;
  return tail[1].replace(/[ \u00a0\u202f.]/g, "").replace(/^0+(?=\d)/u, "");
}

function enrichPrice(price, status) {
  if (!price || status === "disputed") return { price, status };
  const raw = price.raw_text;
  if (typeof raw === "string" && !OTHER_CURRENCY.test(raw)) {
    const parsed = classify(raw) || bareThousands(raw);
    if (parsed?.kind === "fixed") {
      return {
        status: "confirmed",
        price: { ...price, kind: "fixed", amount: parsed.amount, printed_currency: "UZS", raw_text: raw },
      };
    }
    if (parsed) {
      return {
        status: status === "confirmed" ? "unknown" : status,
        price: { ...price, kind: parsed.kind === "range" ? "range" : "unknown", amount: null, printed_currency: "UZS", raw_text: raw },
      };
    }
  }
  return { price, status };
}

// The model sometimes leaves a combination's price empty while the printed
// price(s) are present as price evidence (e.g. a dish with several sizes, or a
// price duplicated in a note). Recover them from that evidence.
function fillFromEvidence(price, combo, evidence) {
  if (!price || typeof price.raw_text === "string" || !Array.isArray(evidence)) return price;
  const byId = new Map(evidence.map((entry) => [entry.evidence_id, entry]));
  const texts = (combo.price_evidence_ids ?? combo.evidence_ids ?? [])
    .map((id) => byId.get(id))
    .filter((entry) => entry?.kind === "price" && typeof entry.original === "string")
    .map((entry) => entry.original.trim());
  if (!texts.length || !texts.every((text) => amountInText(text) !== null)) return price;
  return { ...price, raw_text: texts.join(" · ") };
}

function enrichItem(item, evidence) {
  if (!item?.ordering?.combinations) return item;
  return {
    ...item,
    ordering: {
      ...item.ordering,
      combinations: item.ordering.combinations.map((combo) => {
        const filled = fillFromEvidence(combo.original_price, combo, evidence);
        const next = enrichPrice(filled, combo.price_status);
        const multi = typeof filled?.raw_text === "string" && filled.raw_text.includes(" · ") && next.price.kind === "unknown";
        return { ...combo, original_price: multi ? { ...next.price, raw_text: filled.raw_text, printed_currency: "UZS" } : next.price, price_status: next.status };
      }),
    },
  };
}

module.exports = { classify, enrichItem, amountInText };
