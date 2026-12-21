import assert from "node:assert/strict";
import { test } from "node:test";
import { authorizationTypes, type ExactEIP3009Payload } from "@x402/evm";
import { verifyTypedData } from "viem";
import { verifyRequestSchema } from "../shared/contracts.js";
import { basePaymentFixture, fixturePaymentConfiguration } from "../testing/basePaymentFixture.js";
import { BasePaymentError, createBasePaymentQuote, verifyBasePayment } from "./basePayment.js";

const code = (expected: string) => (error: unknown) => error instanceof BasePaymentError && error.code === expected;

test("x402 standard client reads the bound quote and uses only an off-chain native-USDC authorization", async () => {
  const fixture = await basePaymentFixture();
  assert.equal(fixture.payload.x402Version, 2);
  assert.equal(fixture.challenge.body.quote.requestHash, fixture.source.requestHash);
  assert.equal(fixture.challenge.headers["ATTESTDNS-QUOTE"], fixture.quote.id);
  assert.equal(fixture.payload.resource!.url, "https://ai-pulse.tech/attestdns/api/verify");
  assert.equal(JSON.stringify(fixture.challenge).includes("private-customer"), false);
  assert.equal(fixture.signedMessages.length, 1);
  assert.equal(fixture.signedMessages[0].primaryType, "TransferWithAuthorization");
  assert.equal(fixture.signedMessages[0].domain!.chainId, 8453);
  assert.equal(fixture.signedMessages[0].domain!.verifyingContract, fixturePaymentConfiguration.asset.address);
  const result = await verifyBasePayment(fixture.input, async (payload, requirements) => {
    const exact = payload.payload as ExactEIP3009Payload;
    const authorization = exact.authorization;
    const isValid = await verifyTypedData({ address: authorization.from, signature: exact.signature!,
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: fixturePaymentConfiguration.asset.address },
      types: authorizationTypes, primaryType: "TransferWithAuthorization", message: {
        ...authorization, value: BigInt(authorization.value), validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore),
      } });
    assert.equal(requirements.amount, "10000");
    return { isValid, payer: authorization.from };
  }, { now: fixture.now });
  assert.equal(result.payer, fixture.account.address.toLowerCase());
  assert.notEqual(result.payer, fixture.source.recipient);
  assert.match(result.authorizationId, /^eip3009_[0-9a-f]{64}$/);
});

test("changed resource, chain, token, payee, price, lifetime and domain metadata fail before provider verification", async () => {
  const fixture = await basePaymentFixture();
  let calls = 0;
  const verify = async () => { calls++; return { isValid: true, payer: fixture.account.address }; };
  for (const change of [
    { network: "eip155:42161" }, { asset: "0x" + "3".repeat(40) }, { payTo: "0x" + "3".repeat(40) },
    { amount: "10001" }, { maxTimeoutSeconds: 600 }, { scheme: "upto" },
    { extra: { ...fixture.payload.accepted.extra, version: "1" } },
    { extra: { ...fixture.payload.accepted.extra, assetTransferMethod: "permit2" } },
  ]) {
    const payload = structuredClone(fixture.payload); Object.assign(payload.accepted, change);
    await assert.rejects(verifyBasePayment({ ...fixture.input, paymentHeader: fixture.header(payload) }, verify, { now: fixture.now }), code("payment_terms_mismatch"));
  }
  const payload = structuredClone(fixture.payload); payload.resource!.url = "https://other.example/verify";
  await assert.rejects(verifyBasePayment({ ...fixture.input, paymentHeader: fixture.header(payload) }, verify, { now: fixture.now }), code("payment_terms_mismatch"));
  assert.equal(calls, 0);
});

test("transfer recipient and value must match the reviewed financial terms", async () => {
  const fixture = await basePaymentFixture();
  let calls = 0;
  for (const change of [{ to: "0x" + "3".repeat(40) }, { value: "9999" }]) {
    const payload = structuredClone(fixture.payload);
    Object.assign((payload.payload as ExactEIP3009Payload).authorization, change);
    await assert.rejects(verifyBasePayment({ ...fixture.input, paymentHeader: fixture.header(payload) }, async () => {
      calls++; return { isValid: true, payer: fixture.account.address };
    }, { now: fixture.now }), code("payment_terms_mismatch"));
  }
  assert.equal(calls, 0);
});

test("malformed authorization numbers fail with a redacted payment error rather than a numeric parser exception", async () => {
  const fixture = await basePaymentFixture();
  for (const value of ["private-invalid-number", "-1", "01", "1.5", "1e4", (2n ** 256n).toString()]) {
    const payload = structuredClone(fixture.payload);
    (payload.payload as ExactEIP3009Payload).authorization.validBefore = value;
    await assert.rejects(verifyBasePayment({ ...fixture.input, paymentHeader: fixture.header(payload) }, fixture.verify, { now: fixture.now }), error => {
      assert.equal((error as Error).message.includes("private-invalid-number"), false);
      return code("payment_payload_invalid")(error);
    });
  }
});

test("a changed request, recipient or idempotency key cannot reuse the stored quote", async () => {
  const fixture = await basePaymentFixture();
  const changed = await fixture.policy.prepare(verifyRequestSchema.parse({
    targetUrl: "https://example.com/other-record", parsePath: "$.balance", recipient: fixture.source.recipient,
  }));
  for (const input of [
    { ...fixture.input, source: changed },
    { ...fixture.input, source: { ...fixture.source, recipient: "0x" + "3".repeat(40) } },
    { ...fixture.input, idempotencyKey: "different_request_key_1234" },
  ]) await assert.rejects(verifyBasePayment(input, fixture.verify, { now: fixture.now }), code("payment_request_changed"));
});

test("expired quote, stale source check and unusable authorization lifetime are distinct failures", async () => {
  const fixture = await basePaymentFixture();
  await assert.rejects(verifyBasePayment(fixture.input, fixture.verify, { now: fixture.quote.expiresAt }), code("payment_quote_expired"));
  await assert.rejects(verifyBasePayment({ ...fixture.input, source: { ...fixture.source, destinationExpiresAt: fixture.now } }, fixture.verify,
    { now: fixture.now }), code("payment_source_stale"));
  const seconds = Math.floor(fixture.now / 1000);
  for (const [change, expected] of [
    [{ validBefore: String(seconds) }, "payment_authorization_expired"],
    [{ validBefore: String(seconds + 3600) }, "payment_authorization_window"],
    [{ validAfter: String(seconds + 60) }, "payment_authorization_window"],
  ] as const) {
    const payload = structuredClone(fixture.payload); Object.assign((payload.payload as ExactEIP3009Payload).authorization, change);
    await assert.rejects(verifyBasePayment({ ...fixture.input, paymentHeader: fixture.header(payload) }, fixture.verify, { now: fixture.now }), code(expected));
  }
});

test("malformed or oversized payment headers and a v1 envelope are rejected", async () => {
  const fixture = await basePaymentFixture();
  for (const header of ["", "private-not-base64", "YQ===", "A".repeat(16_388), Buffer.from('{"x402Version":1}').toString("base64")]) {
    await assert.rejects(verifyBasePayment({ ...fixture.input, paymentHeader: header }, fixture.verify, { now: fixture.now }), code("payment_payload_invalid"));
  }
});

test("provider refusal, missing verified payer and a different payer cannot authorize receipt ownership", async () => {
  const fixture = await basePaymentFixture();
  await assert.rejects(verifyBasePayment(fixture.input, async () => ({ isValid: false, invalidReason: "private-provider-diagnostic" }),
    { now: fixture.now }), code("payment_rejected"));
  for (const payer of [undefined, "0x" + "3".repeat(40)]) await assert.rejects(verifyBasePayment(fixture.input,
    async () => ({ isValid: true, payer }), { now: fixture.now }), code("payment_payer_mismatch"));
  await assert.rejects(verifyBasePayment(fixture.input, async () => { throw new Error("private-provider-diagnostic"); },
    { now: fixture.now }), error => code("payment_facilitator_unavailable")(error) && !(error as Error).message.includes("private-provider-diagnostic"));
});

test("one token authorization has the same durable claim identity across quote identifiers", async () => {
  const fixture = await basePaymentFixture();
  const first = await verifyBasePayment(fixture.input, fixture.verify, { now: fixture.now });
  const idempotencyKey = "another_request_key_1234";
  const quote = createBasePaymentQuote(fixturePaymentConfiguration, fixture.source, idempotencyKey, fixture.now);
  const second = await verifyBasePayment({ ...fixture.input, quote, idempotencyKey }, fixture.verify, { now: fixture.now });
  assert.notEqual(first.quoteId, second.quoteId);
  assert.equal(first.authorizationId, second.authorizationId);
  // No journal is exercised here. The orchestrator must atomically claim this identity before proof execution.
});

test("verification receives immutable terms and cancellation prevents successful authorization", async () => {
  const fixture = await basePaymentFixture();
  const result = await verifyBasePayment(fixture.input, async (payload, requirements) => {
    assert.equal(Object.isFrozen(payload.accepted.extra), true);
    assert.equal(Object.isFrozen(payload.payload.authorization), true);
    assert.throws(() => { requirements.amount = "1"; }, TypeError);
    return { isValid: true, payer: fixture.account.address };
  }, { now: fixture.now });
  assert.equal(Object.isFrozen(result), true);
  const controller = new AbortController(); controller.abort();
  let calls = 0;
  await assert.rejects(verifyBasePayment(fixture.input, async () => { calls++; return { isValid: true }; },
    { now: fixture.now, signal: controller.signal }), code("payment_cancelled"));
  assert.equal(calls, 0);
});
