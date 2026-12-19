export function addDecimal(left, right) {
  const [ai, af = ""] = String(left).split(".");
  const [bi, bf = ""] = String(right).split(".");
  const scale = Math.max(af.length, bf.length);
  const sum = (BigInt(ai + af.padEnd(scale, "0")) + BigInt(bi + bf.padEnd(scale, "0"))).toString().padStart(scale + 1, "0");
  if (!scale) return sum.replace(/^0+(?=\d)/u, "");
  const whole = sum.slice(0, -scale).replace(/^0+(?=\d)/u, "") || "0";
  const frac = sum.slice(-scale).replace(/0+$/u, "");
  return frac ? `${whole}.${frac}` : whole;
}

export function mulDecimal(amount, qty) {
  let total = "0";
  for (let i = 0; i < qty; i += 1) total = addDecimal(total, amount);
  return total;
}

export function payable(combo) {
  return Boolean(
    combo?.available &&
      combo.price_status === "confirmed" &&
      combo.original_price?.kind === "fixed" &&
      combo.original_price.amount &&
      combo.original_price.printed_currency,
  );
}

export function findCombination(dish, optionIds) {
  const wanted = [...optionIds].sort().join(",");
  return dish.ordering.combinations.find(
    (combo) => combo.available && [...combo.option_ids].sort().join(",") === wanted,
  );
}

export function changeQty(lines, dish, combination, delta, variant = null) {
  if (!combination && !variant) return lines;
  const key = variant ? `${dish.dish_id}:choice:${variant.id}` : `${dish.dish_id}:${combination.combination_id}`;
  const current = lines.find((line) => line.key === key);
  if (delta > 0 && combination?.available === false) return lines;
  if (!current && delta < 0) return lines;
  if (!current) return [...lines, { key, dishId: dish.dish_id, combinationId: combination?.combination_id || null, variant, qty: 1 }];
  const qty = current.qty + delta;
  if (qty <= 0) return lines.filter((line) => line.key !== key);
  if (qty > 99) return lines;
  return lines.map((line) => (line.key === key ? { ...line, qty } : line));
}

export function describeLines(lines, items) {
  const dishes = new Map(items.map((item) => [item.dish_id, item]));
  return lines.map((line) => {
    const dish = dishes.get(line.dishId);
    const combo = dish?.ordering.combinations.find((item) => item.combination_id === line.combinationId);
    if (line.variant) {
      return {
        ...line,
        name: dish?.chinese_name || dish?.original_name || "这道菜",
        originalName: dish?.original_name || dish?.chinese_name || "taom",
        label: line.variant.label || "",
        originalLabel: line.variant.originalLabel || line.variant.label || "",
        raw: line.variant.text || "",
        available: true,
        payable: Boolean(line.variant.amount),
        amount: line.variant.amount || null,
        currency: line.variant.amount ? "UZS" : null,
        cny: line.variant.cny || null,
      };
    }
    return {
      ...line,
      name: dish?.chinese_name || dish?.original_name || "这道菜",
      originalName: dish?.original_name || dish?.chinese_name || "taom",
      label: combo?.chinese_label || combo?.original_label || "",
      originalLabel: combo?.original_label || combo?.chinese_label || "",
      raw: combo?.original_price?.raw_text || "",
      available: combo?.available !== false,
      payable: payable(combo),
      amount: combo?.original_price?.amount || null,
      currency: combo?.original_price?.printed_currency || null,
      cny: combo?.original_price?.cny_amount || null,
    };
  });
}

export function uzbekSummary(described) {
  const rows = described.map((line) => {
    const label = line.originalLabel ? ` (${line.originalLabel})` : "";
    const price = line.payable ? ` — ${mulDecimal(line.amount, line.qty)} so'm` : "";
    return `${line.qty} × ${line.originalName}${label}${price}`;
  });
  const totals = subtotals(described);
  const uzs = totals.find(([currency]) => currency === "UZS");
  return ["Buyurtma:", ...rows, uzs ? `Jami: ${uzs[1]} so'm` : "Jami: narx aniqlanmagan"].join("\n");
}

export function cnySubtotal(described) {
  let total = null;
  for (const line of described) {
    if (!line.payable || !line.cny) continue;
    total = addDecimal(total || "0.00", mulDecimal(line.cny, line.qty));
  }
  return total;
}

export function subtotals(described) {
  const totals = new Map();
  for (const line of described) {
    if (!line.payable) continue;
    totals.set(line.currency, addDecimal(totals.get(line.currency) || "0", mulDecimal(line.amount, line.qty)));
  }
  return [...totals.entries()];
}
