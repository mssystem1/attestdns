import assert from "node:assert/strict";
import { test } from "node:test";
import { SourcePolicy, SourcePolicyError } from "./sourcePolicy.js";
import { previewRequestOptions } from "./sourcePreview.js";
import { verifyRequestSchema } from "../shared/contracts.js";
test("preflight keeps TLS hostname verification and connects only to its approved public address", async () => {
  const policy = new SourcePolicy({ resolve: async () => ({ addresses: [{ address: "8.8.8.8", family: 4, ttl: 30 }], dnssec: "insecure" }) });
  const source = await policy.prepare(verifyRequestSchema.parse({ targetUrl: "https://example.com/data", parsePath: "$.status", recipient: "0x" + "1".repeat(40) }));
  const options = previewRequestOptions(source, new AbortController().signal);
  assert.equal(options.rejectUnauthorized, true); assert.equal(options.servername, "example.com");
  options.lookup("rebound.example", {}, (error, address, family) => { assert.equal(error, null); assert.equal(address, "8.8.8.8"); assert.equal(family, 4); });
  assert.throws(() => previewRequestOptions({ ...source, destinationExpiresAt: 0 }, new AbortController().signal), SourcePolicyError);
});
