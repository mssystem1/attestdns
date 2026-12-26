import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { encodePaymentRequiredHeader } from "@x402/core/http";
import { createBuyerClient, type BuyerOptions } from "./buyer.js";
import { BuyerError, buyerReceiptSchema, type BuyerState } from "./contracts.js";
import { verifyBuyerReceipt, verifyBuyerPayment, verifyBuyerReport } from "./verifyReceipt.js";
import { buyerFixture, buyerRpc, nativePaymentRpcReceipt, memoryBuyerJournal } from "../testing/buyerFixture.js";

const code = (expected: string) => (error: unknown) => error instanceof BuyerError && error.code === expected;
function options(f: Awaited<ReturnType<typeof buyerFixture>>): BuyerOptions {
  return { journal: f.journal, expectedPayTo: f.expectedPayTo, signer: f.signer, apiBase: f.apiBase, pollMs: 5, timeoutMs: 2000 };
}
function verifier(f: Awaited<ReturnType<typeof buyerFixture>>) {
  // Explicitly simulated attestor/chain state. SDK signature checks on original live evidence are below.
  return (state: BuyerState, receipt: Parameters<typeof verifyBuyerReceipt>[1]) => verifyBuyerReceipt(state, receipt, {
    rpcUrls: [f.rpc.url], signature: async () => true,
  });
}

test("buyer HTTP E2E: one reviewed authorization, proof, independent checks and keyless journal recovery", async context => {
  const f = await buyerFixture(context);
  const client = createBuyerClient(options(f), { allowLocalHttp: true, verifyReceipt: verifier(f) });
  const result = await client.purchase(f.request);
  assert.equal(result.receipt.payment.amount, "10000"); assert.equal(result.verification.sdkSignatureValid, true);
  assert.equal(result.verification.paymentVerified, true); assert.deepEqual(f.counts, { signatures: 1, proofs: 1, settlements: 1 });
  const persisted = await f.journal.load(); assert.equal(persisted?.phase, "completed"); assert.equal(persisted?.paymentHeader, undefined);
  assert.equal(JSON.stringify(persisted).includes("privateKey"), false);
  const recovered = await createBuyerClient({ ...options(f), signer: undefined }, { allowLocalHttp: true, verifyReceipt: verifier(f) }).resume();
  assert.deepEqual(recovered.receipt.proof, result.receipt.proof);
  assert.deepEqual(f.counts, { signatures: 1, proofs: 1, settlements: 1 });
  assert.equal(f.rpc.methods.some(method => /send|sign/i.test(method)), false);
});

test("a refused data quote exposes an explicit recovery option before signing", async context => {
  const f = await buyerFixture(context);
  const error = { code: "source_access_unavailable", message: "The provider denied access.", requestId: "fixture", retryable: false,
    paymentState: "not_requested", upstreamStatus: 403, recovery: { action: "review_website_report" } };
  const client = createBuyerClient(options(f), { allowLocalHttp: true,
    fetch: async () => Response.json({ error }, { status: 422 }) });
  await assert.rejects(client.purchase(f.request), error => error instanceof BuyerError && error.code === "buyer_http_rejected" &&
    error.quoteFailure?.paymentState === "not_requested" && error.quoteFailure.upstreamStatus === 403 &&
    error.quoteFailure.recovery?.action === "review_website_report");
  assert.deepEqual(f.counts, { signatures: 0, proofs: 0, settlements: 0 });
  assert.equal((await f.journal.load())?.phase, "prepared");
});

test("buyer HTTP E2E: lost paid response and process recovery reuse the original signature and job", async context => {
  const f = await buyerFixture(context, { hold: true }); let dropped = false;
  const fetcher: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    if (new Headers(init?.headers).has("PAYMENT-SIGNATURE") && !dropped) {
      dropped = true; await response.body?.cancel(); throw new TypeError("Fixture connection lost after acceptance");
    }
    return response;
  };
  const client = createBuyerClient({ ...options(f), timeoutMs: 80 }, { allowLocalHttp: true, fetch: fetcher, verifyReceipt: verifier(f) });
  await assert.rejects(client.purchase(f.request), code("buyer_pending"));
  assert.equal(dropped, true); assert.equal((await f.journal.load())?.phase, "authorized");
  assert.deepEqual(f.counts, { signatures: 1, proofs: 1, settlements: 1 }); f.release();
  const recovered = await createBuyerClient({ ...options(f), signer: undefined }, { allowLocalHttp: true, verifyReceipt: verifier(f) }).resume();
  assert.equal(recovered.receipt.id, (await f.journal.load())?.quote?.jobId);
  assert.deepEqual(f.counts, { signatures: 1, proofs: 1, settlements: 1 });
});

test("buyer resumes abandoned proof work after its server lease expires without another authorization", async context => {
  const f = await buyerFixture(context, { hold: true });
  await assert.rejects(createBuyerClient({ ...options(f), timeoutMs: 50 }, { allowLocalHttp: true, verifyReceipt: verifier(f) }).purchase(f.request), code("buyer_pending"));
  const state = await f.journal.load(); assert.ok(state?.quote);
  await f.expireWorkerLease(state.quote.jobId);
  const recovered = await createBuyerClient({ ...options(f), signer: undefined }, { allowLocalHttp: true, verifyReceipt: verifier(f) }).resume();
  f.release();
  assert.equal(recovered.receipt.id, state.quote.jobId);
  assert.deepEqual(f.counts, { signatures: 1, proofs: 2, settlements: 1 });
});

for (const [name, mutate, expected] of [
  ["wrong merchant", (body: any) => { body.accepts[0].payTo = "0x" + "3".repeat(40); }, "buyer_quote_invalid"],
  ["wrong chain", (body: any) => { body.accepts[0].network = "eip155:1"; }, "buyer_quote_invalid"],
  ["wrong token", (body: any) => { body.accepts[0].asset = "0x" + "4".repeat(40); }, "buyer_quote_invalid"],
  ["changed resource", (body: any) => { body.resource.url = "https://untrusted.example/verify"; }, "buyer_quote_invalid"],
  ["price above cap", (body: any) => { body.accepts[0].amount = "100000"; }, "buyer_budget_exceeded"],
  ["expired quote", (body: any) => { body.quote.expiresAt = new Date(0).toISOString(); }, "buyer_quote_expired"],
] as const) {
  test("buyer refuses " + name + " before requesting a signature", async context => {
    const f = await buyerFixture(context);
    const fetcher: typeof fetch = async (input, init) => {
      const response = await fetch(input, init); if (response.status !== 402) return response;
      const body = await response.json(); mutate(body); const headers = new Headers(response.headers);
      headers.set("PAYMENT-REQUIRED", encodePaymentRequiredHeader({ x402Version: body.x402Version, resource: body.resource, accepts: body.accepts }));
      return new Response(JSON.stringify(body), { status: 402, headers });
    };
    const client = createBuyerClient(options(f), { allowLocalHttp: true, fetch: fetcher, verifyReceipt: verifier(f) });
    await assert.rejects(client.purchase(f.request), code(expected));
    assert.deepEqual(f.counts, { signatures: 0, proofs: 0, settlements: 0 });
  });
}

test("buyer rejects header/body disagreement before signing", async context => {
  const f = await buyerFixture(context);
  const fetcher: typeof fetch = async (input, init) => {
    const response = await fetch(input, init); if (response.status !== 402) return response;
    const body = await response.json(); body.accepts[0].amount = "1";
    return new Response(JSON.stringify(body), { status: 402, headers: response.headers });
  };
  await assert.rejects(createBuyerClient(options(f), { allowLocalHttp: true, fetch: fetcher }).purchase(f.request), code("buyer_quote_invalid"));
  assert.equal(f.counts.signatures, 0);
  assert.throws(() => createBuyerClient({ ...options(f), apiBase: "http://external.example/attestdns/api" }), code("buyer_configuration_invalid"));
});

test("buyer does not forward recovery capabilities or sign after an API redirect", async context => {
  const f = await buyerFixture(context); let redirectedRequests = 0;
  const target = createServer((_request, response) => { redirectedRequests++; response.end("unexpected"); }).listen(0, "127.0.0.1");
  await once(target, "listening"); const targetAddress = target.address(); assert.ok(targetAddress && typeof targetAddress !== "string");
  const server = createServer((_request, response) => { response.writeHead(302, { Location: "http://127.0.0.1:" + targetAddress.port + "/capture" }); response.end(); }).listen(0, "127.0.0.1");
  await once(server, "listening"); const address = server.address(); assert.ok(address && typeof address !== "string");
  context.after(() => { for (const current of [server, target]) { current.closeAllConnections(); current.close(); } });
  const client = createBuyerClient({ ...options(f), journal: memoryBuyerJournal(), apiBase: "http://127.0.0.1:" + address.port + "/attestdns/api" }, { allowLocalHttp: true });
  await assert.rejects(client.purchase(f.request), code("buyer_network_unavailable"));
  assert.equal(redirectedRequests, 0); assert.equal(f.counts.signatures, 0);
});

test("buyer detects a mismatched USDC authorization nonce independently of the server receipt", async context => {
  const f = await buyerFixture(context, { wrongNonce: true });
  const client = createBuyerClient(options(f), { allowLocalHttp: true, verifyReceipt: verifier(f) });
  await assert.rejects(client.purchase(f.request), code("buyer_receipt_invalid"));
  await assert.rejects(client.resume(), code("buyer_receipt_invalid"));
  assert.deepEqual(f.counts, { signatures: 1, proofs: 1, settlements: 1 });
});

test("buyer rejects a receipt for another recipient before publishing it", async context => {
  const f = await buyerFixture(context);
  const fetcher: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    if (!String(input).endsWith("/receipt")) return response;
    const body = await response.json(); body.proof.recipient = "0x" + "3".repeat(40);
    return new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
  };
  await assert.rejects(createBuyerClient(options(f), { allowLocalHttp: true, fetch: fetcher, verifyReceipt: verifier(f) }).purchase(f.request), code("buyer_receipt_invalid"));
  assert.equal((await f.journal.load())?.receipt, undefined); assert.equal(f.counts.signatures, 1);
});

test("an interrupted signer is not invoked again when the journal is resumed", async context => {
  const f = await buyerFixture(context); let attempts = 0;
  const client = createBuyerClient({ ...options(f), signer: { address: f.account.address,
    signTypedData: async () => { attempts++; throw new Error("Fixture signer interrupted"); } } }, { allowLocalHttp: true });
  await assert.rejects(client.purchase(f.request), code("buyer_authorization_uncertain"));
  assert.equal((await f.journal.load())?.phase, "signing");
  await assert.rejects(client.resume(), code("buyer_authorization_uncertain"));
  assert.equal(attempts, 1); assert.equal(f.counts.proofs, 0);
});

test("an unavailable paid data report is recovered without another purchase", async context => {
  const f = await buyerFixture(context, { failProof: true });
  const client = createBuyerClient(options(f), { allowLocalHttp: true, verifyReport: (state, report) => verifyBuyerReport(state, report, [f.rpc.url]) });
  const purchase = await client.purchase(f.request);
  assert.equal(purchase.report.status, "unavailable"); assert.equal(purchase.receipt, null);
  assert.equal(purchase.verification.paymentVerified, true);
  assert.deepEqual((await client.resume()).report, purchase.report);
  await assert.rejects(client.purchase({ ...f.request, targetUrl: "https://example.com/another" }), code("buyer_request_changed"));
  assert.deepEqual(f.counts, { signatures: 1, proofs: 1, settlements: 1 });
});

test("buyer independently verifies the original live Primus signature during archived receipt recovery", async context => {
  const receipt = buyerReceiptSchema.parse(JSON.parse(readFileSync(new URL("../../docs/evidence/browser-base-x402.json", import.meta.url), "utf8")).receipt);
  const state: BuyerState = { version: 1, phase: "authorized", apiBase: "https://www.ai-pulse.tech/attestdns/api", buyer: receipt.payment.payer,
    expectedPayTo: "0x" + "2".repeat(40), maxAmount: "50000", request: receipt.request, idempotencyKey: randomBytes(32).toString("base64url"),
    recoveryToken: randomBytes(32).toString("base64url"), createdAt: Date.parse(receipt.createdAt), authorizationNonce: "0x" + "1".repeat(64),
    quote: { id: "attq_" + "1".repeat(32), jobId: receipt.id, requestHash: receipt.requestHash, expiresAt: Date.parse(receipt.createdAt) + 300000,
      protocol: { x402Version: 2, resource: { url: "https://ai-pulse.tech/attestdns/api/verify", description: "AttestDNS HTTPS attestation", mimeType: "application/json" },
        accepts: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: "0x" + "2".repeat(40),
          maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2", assetTransferMethod: "eip3009" } }] } } };
  const rpc = await buyerRpc(context, () => nativePaymentRpcReceipt(state, receipt.payment));
  const result = await verifyBuyerReceipt(state, receipt, { rpcUrls: [rpc.url] });
  assert.equal(result.sdkSignatureValid, true); assert.equal(result.paymentVerified, true);
  await assert.rejects(verifyBuyerReceipt(state, { ...receipt, proof: { ...receipt.proof, timestamp: receipt.proof.timestamp + 1 } }, { rpcUrls: [rpc.url] }), code("buyer_receipt_invalid"));
  await assert.rejects(verifyBuyerReceipt(state, { ...receipt, proof: { ...receipt.proof, data: '{"unexpected":"value"}' } }, { rpcUrls: [rpc.url] }), code("buyer_receipt_invalid"));
  await verifyBuyerPayment(state, receipt, [rpc.url]);
});
