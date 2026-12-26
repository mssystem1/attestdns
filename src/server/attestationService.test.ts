import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { verifyRequestSchema, jobSchema } from "../shared/contracts.js";
import { fixturePaymentConfiguration } from "../testing/basePaymentFixture.js";
import { createAttestationService, AttestationAccessError, AttestationConflictError } from "./attestationService.js";
import { capability, createMemoryJournal } from "./journalStore.js";
import { SourcePolicy, SourcePolicyError } from "./sourcePolicy.js";
import type { PublicProofEngine, VerifiedPublicProof } from "./publicProofEngine.js";
import type { CheckedSettlement } from "./baseSettlement.js";
import { once } from "node:events";
import { createApp } from "./app.js";
import { createWalletSessions } from "./walletSession.js";
import { marketplaceReportPath, marketplaceReportUrl } from "./basePayment.js";

const evidence = JSON.parse(readFileSync(new URL("../../docs/evidence/primus-public-service.json", import.meta.url), "utf8"));
async function fixture(options: { loseResponse?: boolean; failProof?: boolean; website?: boolean } = {}) {
  const store = createMemoryJournal(); const account = privateKeyToAccount(generatePrivateKey());
  const request = verifyRequestSchema.parse({ recipient: "0x" + "1".repeat(40), ...(options.website
    ? { targetUrl: "https://api.bybit.com/v5/system/status", reportType: "website" } : { targetUrl: evidence.source, parsePath: "$.title" }) });
  const access = { idempotencyKey: capability(), recoveryToken: capability() };
  let proofs = 0; let websiteChecks = 0; let settlements = 0; let chainVisible = !options.loseResponse; let authorizations = 0;
  const policy = new SourcePolicy({ resolve: async () => ({ addresses: [{ address: "8.8.8.8", family: 4, ttl: 30 }], dnssec: "insecure" }) });
  const checked: CheckedSettlement = { success: true, network: "eip155:8453", payer: account.address.toLowerCase(),
    amount: "10000", transaction: "0x" + "a".repeat(64) as `0x${string}`, blockNumber: "73353420" };
  const dependencies = { inspectSource: async () => ({checkedAt: new Date().toISOString(), sourceUrl: "https://example.com", verified: false as const, fields: [{path:"$.status", label:"Status", type:"text" as const, numeric:false}]}), store, payment: fixturePaymentConfiguration, sourcePolicy: policy,
    observeWebsite: async (source: { url: string; hostname: string }) => {
      assert.equal(settlements, 1); assert.equal(chainVisible, true); websiteChecks++;
      return { url: source.url, hostname: source.hostname, checkedAt: new Date().toISOString(), status: 403,
        responseType: "webpage" as const, dnssec: "insecure" as const, tlsProtocol: "TLSv1.3" };
    },
    verifyPayment: async () => { authorizations++; return { isValid: true, payer: account.address }; },
    engine: { execute: async (_input, execution) => {
      assert.equal(settlements, 1); assert.equal(chainVisible, true);
      proofs++; assert.equal(execution.verifiedOwner, account.address.toLowerCase());
      await execution.onStage?.("verifying", new AbortController().signal);
      if (options.failProof) throw new Error("credential=DO_NOT_DISCLOSE");
      // Coordinator fixture only: real cryptographic verification is covered by the engine/evidence tests.
      return structuredClone(evidence) as VerifiedPublicProof;
    } } as PublicProofEngine,
    settlement: {
      checkpoint: async () => "73353419",
      settle: async () => { settlements++; if (options.loseResponse) throw new Error("lost_response"); return { transaction: checked.transaction }; },
      reconcile: async () => chainVisible && settlements > 0 ? checked : null,
    },
  };
  const service = createAttestationService(dependencies);
  const quote = await service.request(request, access); assert.equal(quote.status, 402);
  if (quote.status !== 402) throw new Error();
  const client = new x402Client().register("eip155:8453", new ExactEvmScheme(account));
  const payload = await client.createPaymentPayload(decodePaymentRequiredHeader(quote.challenge.headers["PAYMENT-REQUIRED"]));
  const paid = { ...access, quoteId: quote.quote.id, paymentHeader: encodePaymentSignatureHeader(payload) };
  return { store, account, request, access, service, dependencies, quote, paid,
    visible: () => { chainVisible = true; }, counts: () => ({ proofs, settlements, authorizations }), websiteChecks: () => websiteChecks };
}

test("concurrent retries create one proof and one settlement, with verified payer ownership", async () => {
  const f = await fixture();
  const responses = await Promise.all(Array.from({ length: 2 }, () => f.service.request(f.request, f.paid)));
  await Promise.all(responses.map(response => response.status === 202 && response.run()));
  assert.equal(f.counts().proofs, 1); assert.equal(f.counts().settlements, 1);
  const receipt = await f.service.receipt(f.quote.jobId, f.access); assert.ok(receipt);
  assert.equal(receipt.payment.amount, "10000"); assert.equal(receipt.proof.data, evidence.proof.data);
  await assert.rejects(f.service.receipt(f.quote.jobId, { wallet: f.request.recipient }), AttestationAccessError);
  await assert.rejects(f.service.job(f.quote.jobId, { recoveryToken: capability() }), AttestationAccessError);
  assert.equal((await f.service.history(f.account.address)).jobs.length, 1);
  assert.equal((await f.service.history(f.request.recipient)).jobs.length, 0);
  assert.deepEqual(await f.service.stats(), { attestations: 1, wallets: 1, sources: 1 });
  assert.equal((await f.store.get<{ payment?: unknown }>("job:" + f.quote.jobId))?.payment, undefined);
  const retry = await f.service.request(f.request, f.paid); if (retry.status === 202) await retry.run();
  assert.equal(f.counts().proofs, 1); assert.equal(f.counts().settlements, 1);
});

test("lost settlement response waits for chain payment before proving and recovers without another charge", async () => {
  const f = await fixture({ loseResponse: true });
  const started = await f.service.request(f.request, f.paid); if (started.status !== 202) throw new Error(); await started.run();
  assert.equal((await f.service.job(f.quote.jobId, f.access)).stage, "reconciling");
  assert.equal(f.counts().proofs, 0);
  assert.equal(await f.service.receipt(f.quote.jobId, f.access), null);
  f.visible(); const restarted = createAttestationService(f.dependencies);
  await (await restarted.resume(f.quote.jobId, f.access)).run();
  assert.equal((await restarted.job(f.quote.jobId, f.access)).stage, "completed");
  assert.equal(f.counts().proofs, 1); assert.equal(f.counts().settlements, 1);
});

test("a paid proof failure still has an exportable outcome and excludes private diagnostics", async () => {
  const f = await fixture({ failProof: true }); const response = await f.service.request(f.request, f.paid);
  if (response.status !== 202) throw new Error(); await response.run();
  const job = await f.service.job(f.quote.jobId, f.access);
  assert.equal(job.stage, "completed"); assert.equal(job.reportStatus, "unavailable"); assert.equal(f.counts().settlements, 1);
  assert.equal(JSON.stringify(job).includes("DO_NOT_DISCLOSE"), false);
  assert.equal(await f.service.receipt(f.quote.jobId, f.access), null);
  const outcome = await f.service.deliverable(f.quote.jobId, { wallet: f.account.address });
  assert.equal(outcome.report?.status, "unavailable");
  assert.equal(outcome.report?.evidence.payment.amount, "10000");
  assert.equal(JSON.stringify(outcome).includes("DO_NOT_DISCLOSE"), false);
});

test("a website report records an access refusal after one confirmed payment and reopens in payer history", async () => {
  const f = await fixture({ website: true });
  assert.equal(f.websiteChecks(), 0);
  const started = await f.service.request(f.request, f.paid);
  assert.equal(started.status, 202);
  if (started.status !== 202) throw new Error();
  await Promise.all([started.run(), started.run()]);
  const outcome = await f.service.deliverable(f.quote.jobId, { wallet: f.account.address });
  assert.equal(outcome.report?.status, "observed");
  assert.equal(outcome.report?.evidence.website?.status, 403);
  assert.equal(outcome.report?.evidence.payment.amount, "10000");
  assert.ok(outcome.paymentResponseHeader);
  assert.equal(outcome.receipt, null);
  assert.equal(f.websiteChecks(), 1);
  assert.equal(f.counts().settlements, 1);
  assert.equal(f.counts().proofs, 0);
  assert.equal((await f.service.history(f.account.address)).jobs[0]?.reportStatus, "observed");
  await assert.rejects(f.service.deliverable(f.quote.jobId, { wallet: f.request.recipient }), AttestationAccessError);
});

test("one token authorization cannot be attached to another request or recovery capability", async () => {
  const f = await fixture(); await f.service.request(f.request, f.paid);
  await assert.rejects(f.service.request({ ...f.request, parsePath: "$.id" }, f.paid), /request changed/i);
  await assert.rejects(f.service.request(f.request, { ...f.paid, recoveryToken: capability() }), AttestationAccessError);
  const other = { idempotencyKey: capability(), recoveryToken: capability() };
  const quote = await f.service.request(f.request, other); if (quote.status !== 402) throw new Error();
  await assert.rejects(f.service.request(f.request, { ...other, quoteId: quote.quote.id, paymentHeader: f.paid.paymentHeader }), AttestationConflictError);
});

test("cancelling an authorized job prevents proof execution and settlement", async () => {
  const f = await fixture(); const started = await f.service.request(f.request, f.paid); if (started.status !== 202) throw new Error();
  await f.service.cancel(f.quote.jobId, f.access); await started.run();
  assert.equal((await f.service.job(f.quote.jobId, f.access)).stage, "cancelled");
  assert.equal(f.counts().proofs, 0); assert.equal(f.counts().settlements, 0);
  const late = await fixture(); const queued = await late.service.request(late.request, late.paid); if (queued.status !== 202) throw new Error();
  const restarted = createAttestationService({ ...late.dependencies, now: () => Date.now() + 301_000 });
  await (await restarted.resume(late.quote.jobId, late.access)).run();
  assert.equal((await restarted.job(late.quote.jobId, late.access)).stage, "failed");
  assert.equal(late.counts().proofs, 0); assert.equal(late.counts().settlements, 0);
});

test("public HTTP purchase, private receipt, wallet history and CORS enforce their contract", async context => {
  const f = await fixture(); const background: Promise<unknown>[] = [];
  const server = createApp({ service: f.service, sessions: createWalletSessions(f.store, "https://ai-pulse.tech"),
    background: work => background.push(work), origin: "https://ai-pulse.tech" }).listen(0, "127.0.0.1");
  context.after(() => { server.closeAllConnections(); server.close(); }); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw new Error();
  const origin = "http://127.0.0.1:" + address.port;
  const headers = { "Content-Type": "application/json", "Idempotency-Key": f.paid.idempotencyKey,
    "PULSE-RECOVERY-TOKEN": f.paid.recoveryToken, "ATTESTDNS-QUOTE": f.paid.quoteId };
  const quote = await fetch(origin + "/verify", { method: "POST", headers, body: JSON.stringify(f.request) });
  assert.equal(quote.status, 402); assert.ok(quote.headers.get("PAYMENT-REQUIRED"));
  const blocked = await fetch(origin + "/verify", { method: "POST", headers: { ...headers, Origin: "https://other.example" }, body: JSON.stringify(f.request) });
  assert.equal(blocked.status, 403); assert.equal(blocked.headers.get("Access-Control-Allow-Origin"), null);
  const paid = await fetch(origin + "/verify", { method: "POST", headers: { ...headers, "PAYMENT-SIGNATURE": f.paid.paymentHeader }, body: JSON.stringify(f.request) });
  assert.equal(paid.status, 202); const started = await paid.json(); assert.equal(started.job.id, f.quote.jobId);
  assert.equal(jobSchema.safeParse(started.job).success, true);
  await Promise.all(background);
  assert.equal((await fetch(origin + "/jobs/" + f.quote.jobId + "/receipt")).status, 404);
  assert.equal((await fetch(origin + "/history")).status, 401);
  const receipt = await fetch(origin + "/receipts/" + f.quote.jobId, { headers: { "PULSE-RECOVERY-TOKEN": f.access.recoveryToken } });
  assert.equal(receipt.status, 200); assert.ok(receipt.headers.get("PAYMENT-RESPONSE"));
  const challenge = await (await fetch(origin + "/auth/challenge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet: f.account.address }) })).json();
  const signature = await f.account.signMessage({ message: challenge.message });
  const session = await (await fetch(origin + "/auth/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet: f.account.address, nonce: challenge.nonce, signature }) })).json();
  const history = await (await fetch(origin + "/history", { headers: { Authorization: "Bearer " + session.token } })).json();
  assert.equal(history.jobs[0].id, f.quote.jobId);
  assert.equal(JSON.stringify(history).includes("paymentPayload"), false);
});

test("unsupported sources never receive payment terms or start paid work", async () => {
 const f = await fixture(); const service = createAttestationService({...f.dependencies, inspectSource:async()=>{throw new SourcePolicyError("source_response_type",422);}});
 await assert.rejects(service.request(f.request,{idempotencyKey:capability(),recoveryToken:capability()}), error=>error instanceof SourcePolicyError && error.code==="source_response_type");
 assert.deepEqual(f.counts(), {proofs:0,settlements:0,authorizations:0});
});

test("a standard marketplace x402 retry purchases one report without custom headers", async context => {
  const f = await fixture();
  const service = createAttestationService({
    ...f.dependencies,
    verifyPayment: async payload => {
      assert.equal(Object.hasOwn(payload.accepted.extra, "attestdnsQuote"), false);
      return { isValid: true, payer: f.account.address };
    },
  });
  const server = createApp({ service, sessions: createWalletSessions(f.store, "https://ai-pulse.tech") }).listen(0, "127.0.0.1");
  context.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = "http://127.0.0.1:" + address.port + marketplaceReportPath;
  const post = (request: unknown, signature?: string) => fetch(endpoint, { method: "POST", body: JSON.stringify(request),
    headers: { "Content-Type": "application/json", ...(signature ? { "PAYMENT-SIGNATURE": signature } : {}) } });
  const challenge = await post(f.request);
  assert.equal(challenge.status, 402);
  const terms = decodePaymentRequiredHeader(challenge.headers.get("PAYMENT-REQUIRED")!);
  assert.equal(terms.resource.url, marketplaceReportUrl);
  const client = new x402Client().register("eip155:8453", new ExactEvmScheme(f.account));
  const payload = await client.createPaymentPayload(terms);
  const authorization = encodePaymentSignatureHeader(payload);
  const altered = await post({ ...f.request, parsePath: "$.id" }, authorization);
  assert.equal((await altered.json()).error.code, "payment_request_changed");
  assert.equal(f.counts().proofs, 0);
  const result = await post(f.request, authorization);
  assert.equal(result.status, 200);
  const { report, receipt } = await result.json();
  assert.equal(report.id, receipt.id);
  assert.equal(receipt.payment.amount, "10000");
  assert.ok(result.headers.get("PAYMENT-RESPONSE"));
  assert.equal((await post(f.request, authorization)).status, 200);
  assert.equal(f.counts().proofs, 1);
  assert.equal(f.counts().settlements, 1);
});
