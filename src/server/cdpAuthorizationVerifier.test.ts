import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { importJWK, jwtVerify } from "jose";
import { basePaymentFixture, fixturePaymentConfiguration } from "../testing/basePaymentFixture.js";
import { BasePaymentError, verifyBasePayment } from "./basePayment.js";
import { createCdpAuthorizationVerifier } from "./cdpAuthorizationVerifier.js";
import type { BaseProviderConfiguration } from "./paymentConfig.js";

const code = (expected: string) => (error: unknown) => error instanceof BasePaymentError && error.code === expected;
async function listen(context: TestContext, handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  context.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}
// Production configuration accepts only the canonical CDP origin. Local URLs are injected only by these fixtures.
const configuration = (url: string): BaseProviderConfiguration => ({
  ...fixturePaymentConfiguration, facilitatorUrl: url as BaseProviderConfiguration["facilitatorUrl"],
});

test("Base payment adapter sends the x402 v2 verify contract with a correctly scoped PULSE CDP JWT", async context => {
  const fixture = await basePaymentFixture();
  const requests: { method: string; path: string; authorization: string; body: unknown }[] = [];
  const origin = await listen(context, async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push({ method: request.method!, path: request.url!, authorization: request.headers.authorization!, body: JSON.parse(body) });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ isValid: true, payer: fixture.account.address }));
  });
  const verifier = createCdpAuthorizationVerifier(configuration(origin + "/x402"));
  const result = await verifyBasePayment(fixture.input, verifier, { now: fixture.now });
  assert.equal(result.payer, fixture.account.address.toLowerCase());
  assert.equal(requests.length, 1);
  assert.deepEqual([requests[0].method, requests[0].path], ["POST", "/x402/verify"]);
  assert.deepEqual(requests[0].body, { x402Version: 2, paymentPayload: result.paymentPayload, paymentRequirements: fixture.quote.requirements });
  const decoded = Buffer.from(fixturePaymentConfiguration.cdp.keySecret, "base64");
  const publicKey = await importJWK({ kty: "OKP", crv: "Ed25519", x: decoded.subarray(32).toString("base64url") }, "EdDSA");
  const jwt = await jwtVerify(requests[0].authorization.slice(7), publicKey, { issuer: "cdp", subject: "fixture-only" });
  assert.deepEqual(jwt.payload.uris, ["POST " + new URL(origin).host + "/x402/verify"]);
  assert.equal(Number(jwt.payload.exp) - Number(jwt.payload.iat), 120);
  assert.equal(requests.some(request => request.path.includes("settle")), false);
});

test("verification declines and provider status failures expose stable errors without response diagnostics", async context => {
  const fixture = await basePaymentFixture();
  for (const [status, expected] of [[400, "payment_rejected"], [401, "payment_facilitator_auth_denied"],
    [403, "payment_facilitator_auth_denied"], [422, "payment_rejected"], [429, "payment_facilitator_unavailable"], [503, "payment_facilitator_unavailable"]] as const) {
    const origin = await listen(context, (_request, response) => {
      response.writeHead(status, { "Content-Type": "application/json" }); response.end('{"error":"private-provider-diagnostic"}');
    });
    await assert.rejects(verifyBasePayment(fixture.input, createCdpAuthorizationVerifier(configuration(origin)), { now: fixture.now }), error => {
      assert.equal((error as Error).message.includes("private-provider-diagnostic"), false);
      return code(expected)(error);
    });
  }
  const declined = await listen(context, (_request, response) => {
    response.setHeader("Content-Type", "application/json"); response.end('{"isValid":false,"payer":null,"invalidReason":"private-provider-diagnostic"}');
  });
  await assert.rejects(verifyBasePayment(fixture.input, createCdpAuthorizationVerifier(configuration(declined)), { now: fixture.now }), code("payment_rejected"));
});

test("a facilitator redirect is rejected without sending the CDP authorization to its destination", async context => {
  const fixture = await basePaymentFixture();
  let destinationCalls = 0;
  const destination = await listen(context, (_request, response) => { destinationCalls++; response.end("unexpected"); });
  const origin = await listen(context, (_request, response) => { response.writeHead(307, { Location: destination }); response.end(); });
  await assert.rejects(verifyBasePayment(fixture.input, createCdpAuthorizationVerifier(configuration(origin)), { now: fixture.now }), code("payment_facilitator_unavailable"));
  assert.equal(destinationCalls, 0);
});

test("malformed, non-JSON and oversized streamed verifier replies fail closed", async context => {
  const fixture = await basePaymentFixture();
  for (const [body, mime] of [
    ['{"isValid":"yes"}', "application/json"], ["{private-provider-diagnostic", "application/json"],
    ['{"isValid":true}', "text/html"], [" ".repeat(65_537), "application/json"],
  ]) {
    const origin = await listen(context, (_request, response) => {
      response.setHeader("Content-Type", mime); response.write(body.slice(0, 1024)); response.end(body.slice(1024));
    });
    await assert.rejects(verifyBasePayment(fixture.input, createCdpAuthorizationVerifier(configuration(origin)), { now: fixture.now }), code("payment_facilitator_unavailable"));
  }
});

test("an incomplete provider reply respects the verification deadline", async context => {
  const fixture = await basePaymentFixture();
  const origin = await listen(context, (_request, response) => { response.writeHead(200, { "Content-Type": "application/json" }); response.write('{"isValid":'); });
  await assert.rejects(verifyBasePayment(fixture.input, createCdpAuthorizationVerifier(configuration(origin), { timeoutMs: 150 }),
    { now: fixture.now }), code("payment_facilitator_timeout"));
});

test("caller cancellation aborts the actual verifier HTTP request and prevents successful authorization", async context => {
  const fixture = await basePaymentFixture();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let requests = 0;
  const origin = await listen(context, () => { requests++; entered(); });
  const controller = new AbortController();
  const pending = verifyBasePayment(fixture.input, createCdpAuthorizationVerifier(configuration(origin)), { now: fixture.now, signal: controller.signal });
  await started;
  controller.abort();
  await assert.rejects(pending, code("payment_cancelled"));
  assert.equal(requests, 1);
  await assert.rejects(verifyBasePayment(fixture.input, createCdpAuthorizationVerifier(configuration(origin)),
    { now: fixture.now, signal: controller.signal }), code("payment_cancelled"));
  assert.equal(requests, 1);
});
