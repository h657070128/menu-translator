const UZS = /so['’ʻʼ`]?m|сўм|сум|\bsum\b|\buzs\b/i;
const RANGE = /\d[\d\s.,]*\s*[-–—~～至到]\s*\d/;

function normalizeNumber(token) {
  if (/^\d{1,3}(?:[ \u00a0]\d{3})+$/.test(token)) return token.replace(/[ \u00a0]/g, "");
  if (/^\d{1,3}(?:,\d{3})+$/.test(token)) return token.replace(/,/g, "");
  if (/^\d{1,3}(?:\.\d{3})+$/.test(token)) return token.replace(/\./g, "");
  return token.replace(",", ".");
}

export function parsePrintedPrice(raw) {
  if (raw == null || !String(raw).trim()) {
    return { amount: null, currency: null, kind: "unclear", amounts: [] };
  }
  const text = String(raw).replace(/\u00a0/g, " ");
  let currency = null;
  if (UZS.test(text)) currency = "UZS";
  else if (/¥|元|\bcny\b|\brmb\b/i.test(text)) currency = "CNY";
  else if (/\$|\busd\b/i.test(text)) currency = "USD";
  else if (/€|\beur\b/i.test(text)) currency = "EUR";

  const tokens = [...text.matchAll(/\d{1,3}(?:[ \u00a0]\d{3})+|\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?/g)].map((match) => match[0]);
  const amounts = tokens.map(normalizeNumber);
  if (amounts.length === 0) return { amount: null, currency, kind: "unclear", amounts };
  if (RANGE.test(text) || amounts.length > 1) {
    return { amount: null, currency, kind: "range", amounts };
  }
  return { amount: amounts[0], currency, kind: "unit", amounts };
}

export function verifyPrice(price) {
  const parsed = parsePrintedPrice(price?.raw);
  const modelAmount = price?.amount == null ? null : String(price.amount).replace(/[\s,]/g, "");
  const modelCurrency = price?.currency ? String(price.currency).toUpperCase() : null;
  let status = "ok";
  if (!price?.raw) status = "unclear";
  else if (parsed.kind === "range") status = "range";
  else if (parsed.kind === "unclear" || !parsed.amount) status = "unclear";
  else if (modelAmount && modelAmount !== parsed.amount) status = "mismatch";
  else if (modelCurrency && parsed.currency && modelCurrency !== parsed.currency) status = "mismatch";

  const amount = status === "ok" || status === "mismatch" ? parsed.amount || modelAmount : null;
  return {
    raw: price?.raw ?? null,
    currency: parsed.currency || modelCurrency,
    amount,
    kind: parsed.kind === "range" ? "range" : price?.kind || parsed.kind || "unit",
    status,
    modelAmount,
  };
}
