import assert from "node:assert/strict";
import { test } from "node:test";
import type { Claim } from "../shared/contracts.js";
import { validateSelectedClaimTypes } from "./selectedClaimTypes.js";
import { ProofExecutionError } from "./publicProofProtocol.js";

const claim = (path: string, operation: Claim["operation"] = "reveal"): Claim => ({ name: "value", path, operation,
  ...(operation === "reveal" ? {} : { value: "1" }) });
const code = (expected: string) => (error: unknown) => error instanceof ProofExecutionError && error.code === expected;

test("selected JSON paths require actual object members or array entries", () => {
  validateSelectedClaimTypes({ items: [{ amount: "5000.00" }] }, [claim("$.items[0].amount", "gte")]);
  for (const path of ["$.missing", "$.items[1].amount", "$.constructor", "$.items.length"]) {
    assert.throws(() => validateSelectedClaimTypes({ items: [{ amount: "5000.00" }] }, [claim(path)]), code("proof_field_missing"));
  }
});

test("numeric and text conditions reject incompatible source types without doing the comparison", () => {
  for (const value of ["123.45", 123.45, "-2.5", 0]) validateSelectedClaimTypes({ value }, [claim("$.value", "gte")]);
  for (const value of ["READY", "NaN", "Infinity", "", false, null, {}, []]) {
    assert.throws(() => validateSelectedClaimTypes({ value }, [claim("$.value", "gte")]), code("proof_source_parse_failed"));
  }
  validateSelectedClaimTypes({ status: "READY" }, [claim("$.status", "equals")]);
  assert.throws(() => validateSelectedClaimTypes({ status: 1 }, [claim("$.status", "equals")]), code("proof_source_parse_failed"));
});

test("whole objects cannot become scalar reveals and unit labels never convert source values", () => {
  assert.throws(() => validateSelectedClaimTypes({ privateField: "unrelated" }, [claim("$")]), code("proof_source_parse_failed"));
  validateSelectedClaimTypes({ value: null }, [claim("$.value")]);
  validateSelectedClaimTypes({ value: "5000.00" }, [{ ...claim("$.value", "gte"), unit: "USD", value: "5000.00" }]);
});
