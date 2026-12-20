import assert from "node:assert/strict";
import { test } from "node:test";
import { RequestBudget } from "./requestBudget.js";

test("rate budget resets after its window and bounds identity storage", () => {
  let now = 1000;
  const budget = new RequestBudget({ requestsPerWindow: 2, windowMs: 100, maxIdentities: 2, now: () => now });
  budget.take("a"); budget.take("a");
  assert.throws(() => budget.take("a"), /busy/);
  budget.take("b");
  assert.throws(() => budget.take("c"), /busy/);
  now = 1101;
  budget.take("c"); budget.take("a");
});
