"use strict";
const M = require("./menu-contract");

// Every token in the printed expression must be consumed. Keep quantities and
// tax labels out of the numeric amount; preserve the original string for display.
const before =
    /^(?:税抜(?:き)?|税別|税前|未税|不含税|未稅|不含稅|excluding VAT|excl\.? VAT|before tax|plus tax)$/iu;
const after =
    /^(?:税込(?:み)?|含税|含稅|税后|稅後|including VAT|incl\.? VAT|VAT included|tax included|including tax|after tax)$/iu;
const unit =
    /^(?:(?:一|1)\s*(?:串|本|份|件|個|个|皿|枚)|每(?:串|份|件|个|個)|(?:per|each)\s+(?:skewer|serving|portion|piece|slice)|(?:\/|每)\s*(?:串|份|件|piece|serving|slice)|each)$/iu;
const affix =
    /(?:税抜(?:き)?|税別|税前|未税|不含税|未稅|不含稅|excluding VAT|excl\.? VAT|before tax|plus tax|税込(?:み)?|含税|含稅|税后|稅後|including VAT|incl\.? VAT|VAT included|tax included|including tax|after tax|(?:一|1)\s*(?:串|本|份|件|個|个|皿|枚)|每(?:串|份|件|个|個)|(?:per|each)\s+(?:skewer|serving|portion|piece|slice)|(?:\/|每)\s*(?:串|份|件|piece|serving|slice)|each)/iyu;
const num = /(?:[1-9]\d{0,2}(?:,\d{3})+|\d+)(?:\.\d{1,6})?|[〇零一二三四五六七八九]+/yu;
const currencyToken =
    /(?:JPY|GBP|CNY|RMB|EUR|USD|円|日元|人民币|人民幣|元|英镑|英鎊|£|€|¥|\$|p(?:ence)?)/iyu;
function codeFor(token, confirmed) {
  const s = token.trim().normalize("NFKC").toUpperCase();
  if (["JPY", "円", "日元"].includes(s)) return "JPY";
  if (["£", "GBP", "英镑", "英鎊", "P", "PENCE"].includes(s)) return "GBP";
  if (["CNY", "RMB", "人民币", "人民幣"].includes(s)) return "CNY";
  if (s === "元") return confirmed === "TWD" ? "TWD" : confirmed === "CNY" ? "CNY" : null;
  if (["EUR", "€"].includes(s)) return "EUR";
  if (s === "USD") return "USD";
  if (s === "¥") return ["JPY", "CNY"].includes(confirmed) ? confirmed : null;
  if (s === "$") return ["USD", "CAD", "AUD", "NZD", "SGD", "HKD"].includes(confirmed) ? confirmed : null;
  return null;
}
function tokenize(s) {
  let i = 0;
  const tokens = [];
  while (i < s.length) {
    if (/\s/u.test(s[i])) {
      i++;
      continue;
    }
    let matched = false;
    for (const [type, re] of [["affix", affix], ["currency", currencyToken], ["number", num]]) {
      re.lastIndex = i;
      const match = re.exec(s);
      if (!match) continue;
      tokens.push({type, text: match[0]});
      i = re.lastIndex;
      matched = true;
      break;
    }
    if (!matched || tokens.length > 10) return null;
  }
  return tokens;
}
function atom(s, confirmed) {
  const tokens = tokenize(s);
  if (!tokens) return null;
  const numbers = tokens.filter(t => t.type === "number"),
        currencies = tokens.filter(t => t.type === "currency");
  const affixes = tokens.filter(t => t.type === "affix").map(t => t.text);
  const taxes = affixes.filter(t => before.test(t) || after.test(t)), units = affixes.filter(t => unit.test(t));
  if (numbers.length !== 1 || currencies.length > 1 || taxes.length > 1 || units.length > 1) return null;
  const currency = currencies.length ? codeFor(currencies[0].text, confirmed) : confirmed;
  if (currencies.length && !currency || confirmed && confirmed !== currency) return null;
  const moneyTokens = tokens.filter(t => t.type !== "affix");
  if (moneyTokens.length === 2 &&
      Math.abs(tokens.indexOf(moneyTokens[0]) - tokens.indexOf(moneyTokens[1])) !== 1)
    return null;
  const small = currencies.length && /^(?:p|pence)$/iu.test(currencies[0].text);
  if (small && moneyTokens[0].type !== "number") return null;
  let value = numbers[0].text.replace(/,/g, "").replace(
      /[零〇一二三四五六七八九]/gu, c => String(c === "零" ? 0 : "〇一二三四五六七八九".indexOf(c)));
  value = value.replace(/^0+(?=\d)/u, "").replace(/(\.\d*?)0+$/u, "$1").replace(/\.$/u, "");
  if ((currency === "JPY" || small) && value.includes(".")) return null;
  let coefficient;
  try {
    coefficient = M.decimal(value);
  } catch {
    return null;
  }
  return {
    amount: M.formatted(small ? coefficient / 100n : coefficient),
    currency,
    tax: taxes.length ? after.test(taxes[0]) ? "after" : "before" : "unknown",
    unit: units[0] ?? null
  };
}
function price(raw, confirmed = null) {
  const unknown =
      {kind: "unknown", amount: null, printed_currency: null, raw_text: raw ?? null, tax_basis: "unknown"};
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 2048) return unknown;
  const s = raw.normalize("NFKC").trim(), pair = /^([^()]+?)(?:\s*\(([^()]+)\))?$/u.exec(s);
  if (!pair) return unknown;
  let first = atom(pair[1], confirmed), second = pair[2] ? atom(pair[2], confirmed) : null;
  if (!second?.currency && first?.currency && pair[2]) second = atom(pair[2], first.currency);
  if (!first?.currency && second?.currency) first = atom(pair[1], second.currency);
  if (!first) return unknown;
  let payable = first;
  if (pair[2]) {
    if (!second || first.currency !== second.currency ||
        first.unit && second.unit && first.unit !== second.unit ||
        (first.tax === "after") === (second.tax === "after"))
      return unknown;
    payable = first.tax === "after" ? first : second;
  }
  return {
    kind: "fixed",
    amount: payable.amount,
    printed_currency: payable.currency,
    raw_text: raw,
    tax_basis: payable.tax
  };
}
function denomination(raw) {
  const code = price(raw).printed_currency;
  if (!code) return null;
  for (const segment of raw.normalize("NFKC").split(/[()]/u)) {
    const token = tokenize(segment)?.find(t => t.type === "currency" && codeFor(t.text, null) === code);
    if (token) return {code, raw_text: token.text};
  }
  return null;
}
module.exports = {
  denomination,
  price,
  codeFor
};
