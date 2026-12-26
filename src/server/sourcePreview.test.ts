import assert from "node:assert/strict";
import { test } from "node:test";
import { SourcePolicy, SourcePolicyError } from "./sourcePolicy.js";
import { dataQuoteRefusal, previewRequestOptions } from "./sourcePreview.js";
import { verifyRequestSchema } from "../shared/contracts.js";
test("preflight keeps TLS hostname verification and connects only to its approved public address", async () => {
  const policy = new SourcePolicy({ resolve: async () => ({ addresses: [{ address: "8.8.8.8", family: 4, ttl: 30 }], dnssec: "insecure" }) });
  const source = await policy.prepare(verifyRequestSchema.parse({ targetUrl: "https://example.com/data", parsePath: "$.status", recipient: "0x" + "1".repeat(40) }));
  const options = previewRequestOptions(source, new AbortController().signal);
  assert.equal(options.rejectUnauthorized, true); assert.equal(options.servername, "example.com");
  options.lookup("rebound.example", {}, (error, address, family) => { assert.equal(error, null); assert.equal(address, "8.8.8.8"); assert.equal(family, 4); });
  assert.throws(() => previewRequestOptions({ ...source, destinationExpiresAt: 0 }, new AbortController().signal), SourcePolicyError);
});

test("a refusal offers a connection report and throttling carries the provider cooldown", () => {
  const url = "https://example.com/data";
  const denied = dataQuoteRefusal(url, { status: 403, responseType: "json" }, {});
  assert.equal(denied?.status, 422);
  assert.equal(denied?.retryable, false);
  assert.deepEqual(denied?.details, { upstreamStatus: 403, recovery: { action: "review_website_report" } });

  const limited = dataQuoteRefusal(url, { status: 429, responseType: "json" }, { "retry-after": "45" });
  assert.equal(limited?.status, 429);
  assert.equal(limited?.retryable, true);
  assert.deepEqual(limited?.details, { upstreamStatus: 429, recovery: { action: "retry_quote", retryAfterSeconds: 45 } });

  const unavailable = dataQuoteRefusal(url, { status: 503, responseType: "webpage" }, {});
  assert.equal(unavailable?.status, 503);
  assert.equal(unavailable?.details?.recovery.action, "retry_quote");
  assert.equal(dataQuoteRefusal(url, { status: 200, responseType: "json" }, {}), undefined);
});

test("redirect recovery suggests a clean same-origin address for a fresh quote", () => {
  const url = "https://example.com/data";
  const redirected = { status: 302, responseType: "redirect" as const };
  assert.deepEqual(dataQuoteRefusal(url, redirected, { location: "/public/v2" })?.details, {
    upstreamStatus: 302, recovery: { action: "review_redirect", targetUrl: "https://example.com/public/v2" },
  });
  for (const location of ["https://example.org/data", "/public/v2?session=placeholder", "/data"]) {
    assert.deepEqual(dataQuoteRefusal(url, redirected, { location })?.details, {
      upstreamStatus: 302, recovery: { action: "review_website_report" },
    });
  }
});
