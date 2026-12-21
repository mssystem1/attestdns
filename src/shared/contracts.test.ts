import assert from "node:assert/strict";
import { test } from "node:test";
import { requestedClaims, verifyRequestSchema } from "./contracts.js";

const request = {
  targetUrl: "https://api.example.com/status/record-1", parsePath: "$.status",
  recipient: "0x1111111111111111111111111111111111111111",
};

test("the README URL and parsePath form becomes one reveal claim", () => {
  const parsed = verifyRequestSchema.parse(request);
  assert.equal(parsed.method, "GET");
  assert.deepEqual(requestedClaims(parsed), [{ name: "value", path: "$.status", operation: "reveal" }]);
});

test("URL and authenticated template inputs are mutually exclusive", () => {
  assert.equal(verifyRequestSchema.safeParse({ ...request, templateId: "transfer-status" }).success, false);
  assert.equal(verifyRequestSchema.safeParse({ parsePath: "$.status", recipient: request.recipient }).success, false);
});

test("predicates and unique output names are checked before proof execution", () => {
  const input = { ...request, parsePath: undefined, claims: [{ name: "balance", path: "$.balance", operation: "gte", value: "5000.00", unit: "USD" }] };
  assert.equal(verifyRequestSchema.safeParse(input).success, true);
  assert.equal(verifyRequestSchema.safeParse({ ...input, claims: [{ ...input.claims[0], value: "NaN" }] }).success, false);
  assert.equal(verifyRequestSchema.safeParse({ ...input, claims: [input.claims[0], input.claims[0]] }).success, false);
});

test("upstream POST requires a registered source policy", () => {
  assert.equal(verifyRequestSchema.safeParse({ ...request, method: "POST" }).success, false);
  assert.equal(verifyRequestSchema.safeParse({ ...request, method: "POST", sourceProfileId: "read-status" }).success, true);
});

test("arbitrary headers, cookies and selector expressions cannot enter the public contract", () => {
  assert.equal(verifyRequestSchema.safeParse({ ...request, headers: { Authorization: "secret" } }).success, false);
  assert.equal(verifyRequestSchema.safeParse({ ...request, parsePath: "$..secret" }).success, false);
  assert.equal(verifyRequestSchema.safeParse({ ...request, parsePath: "$.items[?(@.secret)]" }).success, false);
  assert.equal(verifyRequestSchema.safeParse({ ...request, parsePath: "/secret=(.*)/" }).success, false);
  assert.equal(verifyRequestSchema.safeParse({ ...request, parsePath: undefined,
    claims: [{ name: "value", path: "$.status", operation: "regex", value: ".*" }] }).success, false);
});
