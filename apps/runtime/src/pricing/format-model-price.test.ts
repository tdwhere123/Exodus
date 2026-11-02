import assert from "node:assert/strict";
import { test } from "node:test";
import { formatModelPrice, isModelPriceUnknown } from "./format-model-price.js";

test("unknown prices display 未知, never 免费 or fabricated 0", () => {
  assert.equal(formatModelPrice(null), "未知");
  assert.equal(formatModelPrice(undefined), "未知");
  assert.equal(formatModelPrice(Number.NaN), "未知");
  assert.equal(formatModelPrice(Number.POSITIVE_INFINITY), "未知");
  assert.equal(formatModelPrice(Number.NEGATIVE_INFINITY), "未知");
  for (const v of [null, undefined, Number.NaN]) {
    assert.equal(formatModelPrice(v).includes("免费"), false);
    assert.notEqual(formatModelPrice(v), "0");
    assert.equal(isModelPriceUnknown(v), true);
  }
});

test("finite numeric prices stringify without claiming free for unknown", () => {
  assert.equal(formatModelPrice(0), "0");
  assert.equal(formatModelPrice(1.5), "1.5");
  assert.equal(isModelPriceUnknown(0), false);
  assert.equal(isModelPriceUnknown(2), false);
});
