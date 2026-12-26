import { once } from "node:events";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import type { TestContext } from "node:test";
import express from "express";
import { encodeAbiParameters, encodeEventTopics, parseAbiItem, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createApp } from "../server/app.js";
import { createAttestationService, type AttestationJob } from "../server/attestationService.js";
import { createMemoryJournal } from "../server/journalStore.js";
import { createWalletSessions } from "../server/walletSession.js";
import { SourcePolicy } from "../server/sourcePolicy.js";
import { sourceValidationSchema, publicProofContext } from "../server/publicProofProtocol.js";
import { fixturePaymentConfiguration } from "./basePaymentFixture.js";
import { apiVersion, productName, verifyRequestSchema } from "../shared/contracts.js";
import { buyerStateSchema, nativeBaseUsdc, type BuyerState, type BuyerReceipt } from "../client/contracts.js";
import type { BuyerJournal } from "../client/journal.js";
import type { BuyerSigner } from "../client/buyer.js";
import type { BasePaymentVerification } from "../server/basePayment.js";

export function memoryBuyerJournal(): BuyerJournal {
  let value: BuyerState | undefined; let locked = false;
  return { load: async () => value && structuredClone(value), save: async state => { value = buyerStateSchema.parse(structuredClone(state)); },
    async withLock(work) { if (locked) throw new Error("Fixture journal busy"); locked = true; try { return await work(); } finally { locked = false; } } };
}

export function nativePaymentRpcReceipt(state: Pick<BuyerState, "buyer" | "expectedPayTo" | "authorizationNonce">,
  payment: BuyerReceipt["payment"], wrongNonce = false) {
  const blockHash = "0x" + "c".repeat(64); const blockNumber = "0x" + BigInt(payment.blockNumber).toString(16);
  const baseLog = { address: nativeBaseUsdc, blockHash, blockNumber, transactionHash: payment.transaction,
    transactionIndex: "0x0", removed: false };
  const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
  const used = parseAbiItem("event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)");
  return { blockHash, blockNumber, contractAddress: null, cumulativeGasUsed: "0x100", effectiveGasPrice: "0x1",
    from: "0x" + "9".repeat(40), to: nativeBaseUsdc, gasUsed: "0x100", logsBloom: "0x" + "0".repeat(512),
    status: "0x1", transactionHash: payment.transaction, transactionIndex: "0x0", type: "0x2", logs: [
      { ...baseLog, logIndex: "0x0", topics: encodeEventTopics({ abi: [transfer], eventName: "Transfer",
        args: { from: state.buyer as Hex, to: state.expectedPayTo as Hex } }),
        data: encodeAbiParameters([{ type: "uint256" }], [BigInt(payment.amount)]) },
      { ...baseLog, logIndex: "0x1", data: "0x", topics: encodeEventTopics({ abi: [used], eventName: "AuthorizationUsed",
        args: { authorizer: state.buyer as Hex, nonce: (wrongNonce ? "0x" + "0".repeat(64) : state.authorizationNonce) as Hex } }) },
    ] };
}

export async function buyerRpc(context: TestContext, getReceipt: () => unknown) {
  const methods: string[] = [];
  const server = createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk;
    const message = JSON.parse(text); methods.push(message.method);
    const values: Record<string, unknown> = { eth_chainId: "0x2105", eth_getCode: "0x6001", eth_blockNumber: "0x64", eth_call: "0x", eth_getTransactionReceipt: getReceipt() };
    response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: values[message.method] }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening"); context.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address(); if (!address || typeof address === "string") throw new Error();
  return { url: "http://127.0.0.1:" + address.port, methods };
}

export async function buyerFixture(context: TestContext, options: { hold?: boolean; wrongNonce?: boolean; failProof?: boolean } = {}) {
  const account = privateKeyToAccount(generatePrivateKey()); let payment: BasePaymentVerification | undefined;
  const counts = { signatures: 0, proofs: 0, settlements: 0 }; let release = () => {};
  const policy = new SourcePolicy({ resolve: async () => ({ addresses: [{ address: "8.8.8.8", family: 4, ttl: 30 }], dnssec: "insecure" }) });
  const store = createMemoryJournal();
  const paymentResult = () => ({ success: true as const, network: "eip155:8453", payer: account.address,
    transaction: ("0x" + "a".repeat(64)) as Hex, amount: "10000", blockNumber: "100" });
  const service = createAttestationService({ inspectSource: async () => ({checkedAt: new Date().toISOString(), sourceUrl: "https://example.com", verified: false as const, fields: [{path:"$.status", label:"Status", type:"text" as const, numeric:false}]}), store, sourcePolicy: policy, payment: fixturePaymentConfiguration,
    verifyPayment: async () => ({ isValid: true, payer: account.address }),
    engine: { execute: async (request, execution) => {
      counts.proofs++; if (options.hold && counts.proofs === 1) await new Promise<void>(resolve => { release = resolve; });
      if (options.failProof) throw new Error("Fixture proof rejected");
      const source = await policy.prepare(request);
      const original = JSON.parse(readFileSync(new URL("../../docs/evidence/primus-public-service.json", import.meta.url), "utf8"));
      const now = Date.now();
      const proof = { ...original.proof, recipient: request.recipient, request: { url: source.url, method: "GET", header: "", body: "" },
        timestamp: Math.floor(now / 1000), reponseResolve: [{ keyName: "status", parseType: "", parsePath: "$.status" }],
        data: "{}", attConditions: JSON.stringify([{ op: "STREQ", field: "$.status", reveal_id: "status", value: "READY" }]),
        additionParams: JSON.stringify({ ...publicProofContext(execution.jobId, source), algorithmType: "proxytls" }) };
      return { jobId: execution.jobId, requestHash: source.requestHash, proof,
        claims: [{ name: "status", operation: "equals", assertion: "satisfied" }], sdkSignatureValid: true,
        verification: { valid: true, network: "eip155:8453", verifier: "0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE", blockNumber: "100" },
        response: { status: 200, contentType: "application/json", bodyBytes: 18, wireBytes: 100 },
        sourceValidation: sourceValidationSchema.parse({ policyVersion: source.policyVersion, requestHash: source.requestHash,
          dnssec: source.dnssec, validatedAt: source.validatedAt, destinationExpiresAt: source.destinationExpiresAt, addressFamilies: [4] }), startedAt: now, completedAt: now };
    } },
    settlement: { checkpoint: async () => "73353419", settle: async checked => { counts.settlements++; payment = checked; return { transaction: paymentResult().transaction }; },
      reconcile: async () => payment ? paymentResult() : null } });
  const inner = createApp({ service, sessions: createWalletSessions(store, "https://ai-pulse.tech"), sourcePolicy: policy,
    catalog: { apiVersion, product: productName, templates: [], paymentNetworks: ["eip155:8453"], verifierNetworks: ["eip155:8453"], operations: ["reveal", "equals", "gte"], dynamicUrlsAvailable: true } });
  const outer = express(); outer.use("/attestdns/api", inner);
  const server = outer.listen(0, "127.0.0.1"); await once(server, "listening");
  context.after(() => { release(); server.closeAllConnections(); server.close(); });
  const address = server.address(); if (!address || typeof address === "string") throw new Error();
  const rpc = await buyerRpc(context, () => {
    const authorization = payment?.paymentPayload.payload as { authorization?: { nonce: string } } | undefined;
    return authorization?.authorization ? nativePaymentRpcReceipt({ buyer: account.address,
      expectedPayTo: fixturePaymentConfiguration.payTo, authorizationNonce: authorization.authorization.nonce }, paymentResult(), options.wrongNonce) : null;
  });
  const signer: BuyerSigner = { address: account.address, signTypedData: async parameters => {
    counts.signatures++; return account.signTypedData(parameters as Parameters<typeof account.signTypedData>[0]);
  } };
  return { account, signer, counts, rpc, release: () => release(), expireWorkerLease: async (id: string) => {
    const key = "job:" + id; const job = await store.get<AttestationJob>(key); if (!job) throw new Error("Fixture job missing");
    if (!await store.replace(key, job.revision, { ...job, revision: job.revision + 1, lease: { token: "exited-worker", until: 0 } }, 3600)) throw new Error("Fixture revision mismatch");
  }, apiBase: "http://127.0.0.1:" + address.port + "/attestdns/api",
    journal: memoryBuyerJournal(), expectedPayTo: fixturePaymentConfiguration.payTo,
    request: verifyRequestSchema.parse({ targetUrl: "https://example.com/api/record", recipient: account.address,
      claims: [{ name: "status", path: "$.status", operation: "equals", value: "READY" }] }) };
}
