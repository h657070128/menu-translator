"use strict";

const { amountInText } = require("./uzs-price");
const SOURCE = "https://open.er-api.com/v6/latest/CNY";
let cache = null;

function money(amount, places = 2) {
  const text = String(amount);
  const negative = text.startsWith("-");
  const [whole, frac = ""] = text.replace(/^-/u, "").split(".");
  const digits = (whole + frac.padEnd(places, "0")).padStart(places + 1, "0");
  const head = digits.slice(0, -places).replace(/^0+(?=\d)/u, "") || "0";
  const tail = digits.slice(-places);
  return `${negative ? "-" : ""}${head}.${tail}`;
}

function toCny(amount, currency, rates) {
  if (amount == null || !currency || !rates?.perCny) return null;
  const code = String(currency).toUpperCase();
  if (code === "CNY" || code === "RMB") return { amount: money(amount), perCny: "1", asOf: rates.asOf };
  const perCny = rates.perCny[code];
  if (!perCny) return null;
  const scale = 6;
  const [rateWhole, rateFrac = ""] = String(perCny).split(".");
  const [amountWhole, amountFrac = ""] = String(amount).split(".");
  const rateInt = BigInt(rateWhole + rateFrac.padEnd(scale, "0").slice(0, scale));
  const amountInt = BigInt(amountWhole + amountFrac.padEnd(scale, "0").slice(0, scale));
  if (rateInt <= 0n) return null;
  const cents = (amountInt * 100n + rateInt / 2n) / rateInt;
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, "0");
  return { amount: `${whole}.${frac}`, perCny: String(perCny), asOf: rates.asOf };
}

function withCnyNote(text, rates) {
  if (typeof text !== "string" || !text) return text;
  return text.split(" · ").map((segment) => {
    if (/约\s*[\d.]+\s*元/u.test(segment)) return segment;
    const quote = toCny(amountInText(segment), "UZS", rates);
    return quote ? `${segment}（约 ${quote.amount} 元）` : segment;
  }).join(" · ");
}

function attachCny(item, rates) {
  if (!rates || !item?.ordering?.combinations) return item;
  const note = item.display_note;
  return {
    ...item,
    display_note: note ? { original: withCnyNote(note.original, rates), chinese: withCnyNote(note.chinese, rates) } : note,
    ordering: {
      ...item.ordering,
      combinations: item.ordering.combinations.map((combo) => {
        const raw = combo.original_price?.raw_text;
        if (combo.original_price?.kind === "unknown" && combo.price_status !== "confirmed" && typeof raw === "string" && raw.includes(" · ")) {
          return { ...combo, original_price: { ...combo.original_price, raw_text: withCnyNote(raw, rates) } };
        }
        const quote = toCny(combo.original_price?.amount, combo.original_price?.printed_currency, rates);
        if (!quote || combo.price_status !== "confirmed" || combo.original_price?.kind !== "fixed") return combo;
        return { ...combo, original_price: { ...combo.original_price, cny_amount: quote.amount, cny_per_unit: quote.perCny, fx_as_of: quote.asOf } };
      }),
    },
  };
}

async function fromErApi(fetchImpl) {
  const response = await fetchImpl(SOURCE);
  if (!response.ok) throw new Error("汇率暂时取不到");
  const data = await response.json();
  if (data.result !== "success" || !data.rates?.UZS) throw new Error("汇率暂时取不到");
  return { perCny: data.rates, asOf: data.time_last_update_utc, source: "open.er-api.com" };
}

async function fromCurrencyApi(fetchImpl) {
  const response = await fetchImpl("https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/cny.min.json");
  if (!response.ok) throw new Error("汇率暂时取不到");
  const data = await response.json();
  const perCny = data.cny;
  if (!perCny?.uzs) throw new Error("汇率暂时取不到");
  const rates = Object.fromEntries(Object.entries(perCny).map(([code, value]) => [code.toUpperCase(), value]));
  return { perCny: rates, asOf: data.date, source: "currency-api" };
}

async function latest(fetchImpl = globalThis.fetch) {
  if (cache && Date.now() - cache.fetchedAt < 30 * 60 * 1000) return cache;
  let lastError = null;
  for (const load of [fromErApi, fromCurrencyApi, fromErApi]) {
    try {
      const fresh = await load(fetchImpl);
      cache = { ...fresh, fetchedAt: Date.now() };
      return cache;
    } catch (error) {
      lastError = error;
    }
  }
  if (cache) return cache;
  throw lastError;
}

function quoteForClient(rates) {
  if (!rates) return null;
  return {
    asOf: rates.asOf,
    source: rates.source,
    perCny: { UZS: rates.perCny.UZS, USD: rates.perCny.USD, EUR: rates.perCny.EUR, GBP: rates.perCny.GBP, JPY: rates.perCny.JPY },
  };
}

module.exports = { toCny, attachCny, latest, quoteForClient, money };
