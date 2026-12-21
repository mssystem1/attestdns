import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyRequestSchema } from "../shared/contracts.js";
import { openApi } from "./openapi.js";

test("generated request contract keeps defaulted fields optional for browser and agent inputs", () => {
  const schema = openApi.components.schemas.VerifyRequest;
  const required = schema.required ?? [];
  assert.equal(required.includes("method"), false);
  assert.equal(required.includes("inputs"), false);
  assert.equal(required.includes("targetUrl"), false);
  assert.equal(required.includes("templateId"), false);
  assert.equal(required.includes("recipient"), true);
  assert.equal((schema.properties!.method as { default: unknown }).default, "GET");
  const request = verifyRequestSchema.parse({ targetUrl: "https://example.com/record", parsePath: "$.status", recipient: "0x" + "1".repeat(40) });
  assert.equal(request.method, "GET");
  assert.deepEqual(request.inputs, {});
  assert.equal(schema.allOf.length, 3);
});
