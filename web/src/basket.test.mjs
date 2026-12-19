import test from "node:test";
import assert from "node:assert/strict";
import { changeQty, describeLines, subtotals } from "./basket.mjs";

const dish = {
  dish_id: "fish",
  chinese_name: "烤鱼",
  original_name: "Fish",
  ordering: {
    combinations: [
      {
        combination_id: "large-hot",
        option_ids: ["large", "hot"],
        chinese_label: "大份 / 辣味",
        available: true,
        price_status: "confirmed",
        original_price: { kind: "fixed", amount: "16", printed_currency: "GBP", raw_text: "£16" },
      },
      {
        combination_id: "plain",
        option_ids: [],
        available: true,
        price_status: "unknown",
        original_price: { kind: "unknown", amount: null, printed_currency: null, raw_text: "45 000–60 000 soʻm" },
      },
    ],
  },
};

test("a confirmed combination enters its currency subtotal and a missing price does not", () => {
  let lines = changeQty([], dish, dish.ordering.combinations[0], 1);
  lines = changeQty(lines, dish, dish.ordering.combinations[0], 1);
  lines = changeQty(lines, dish, dish.ordering.combinations[1], 1);
  const described = describeLines(lines, [dish]);
  assert.deepEqual(subtotals(described), [["GBP", "32"]]);
});

test("a disabled combination stays in the basket but leaves the subtotal", () => {
  const lines = changeQty([], dish, dish.ordering.combinations[0], 1);
  const disabled = structuredClone(dish);
  disabled.ordering.combinations[0].available = false;
  disabled.ordering.combinations[0].price_status = "disputed";
  const described = describeLines(lines, [disabled]);
  assert.equal(described[0].qty, 1);
  assert.deepEqual(subtotals(described), []);
  assert.equal(changeQty(lines, disabled, disabled.ordering.combinations[0], 1).length, 1);
});
