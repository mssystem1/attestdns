import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { parseEnv } from "node:util";
import { once } from "node:events";
import { createPublicClient, http, parseAbi } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { createRuntime } from "../dist/server/runtime.js";
import { loadProductEnvironment, readConfiguration } from "../dist/server/config.js";
import { capability } from "../dist/server/journalStore.js";
import { verifySdkSignature } from "../dist/server/proofPolicy.js";

async function main() {
// Owner-authorized Base acceptance only. Test wallet keys never enter the application or Vercel environment.
const root = new URL("../../../.env", import.meta.url);
const environment = parseEnv(readFileSync(root, "utf8"));
const account = privateKeyToAccount(environment.TEST_WALLET_PRIVATE_KEY);
assert.equal(account.address.toLowerCase(), environment.TEST_WALLET_ADDRESS.toLowerCase(), "Test wallet pair does not match");
const config = readConfiguration({ ...loadProductEnvironment(), ATTESTDNS_ENABLED_NETWORKS: "base",
  ATTESTDNS_PAY_TO_ADDRESS: environment.ATTESTDNS_PAY_TO_ADDRESS || environment.PAY_TO_ADDRESS });
assert.equal(config.basePayment?.amount, "10000", "This acceptance command only authorizes the reviewed 0.01 USDC fee");
const client = createPublicClient({ chain: base, transport: http(config.basePayment.rpcUrls[0], { retryCount: 0, timeout: 10_000 }) });
const abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const balances = async () => ({ eth: (await client.getBalance({ address: account.address })).toString(),
  usdc: (await client.readContract({ address: config.basePayment.asset.address, abi, functionName: "balanceOf", args: [account.address] })).toString(),
  nonce: await client.getTransactionCount({ address: account.address }) });
const before = await balances(); assert.ok(BigInt(before.usdc) >= 10_000n, "The test wallet needs native Base USDC");
const originIndex = process.argv.indexOf("--api-origin");
const remoteOrigin = originIndex >= 0 ? process.argv[originIndex + 1] : undefined;
if (remoteOrigin) {
  const parsed = new URL(remoteOrigin);
  assert.ok(parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash && parsed.pathname === "/attestdns/api", "Use the owned HTTPS AttestDNS API origin");
}
let server;
if (!remoteOrigin) { const app = await createRuntime(config); server = app.listen(0, "127.0.0.1"); await once(server, "listening"); }
const origin = remoteOrigin ?? "http://127.0.0.1:" + server.address().port;
const request = { targetUrl: "https://raw.githack.com/mssystem1/attestdns/main/fixtures/public-source.json", recipient: account.address,
  claims: [{ name: "status", path: "$.status", operation: "equals", value: "READY" }] };
mkdirSync(new URL("../.pulse/qualification/", import.meta.url), { recursive: true });
const label = remoteOrigin ? "base-remote-purchase" : "base-purchase";
const recoveryFile = new URL("../.pulse/qualification/" + label + "-recovery.json", import.meta.url);
let recovery;
async function call(path, init = {}) {
  const response = await fetch(origin + path, { ...init, redirect: "error", signal: AbortSignal.timeout(30_000) });
  const data = await response.json();
  if (!response.ok && response.status !== 402) throw Object.assign(new Error("Acceptance HTTP request failed"), { code: data.error?.code ?? "acceptance_http_failed" });
  return { response, data };
}
try {
  if (existsSync(recoveryFile) && !process.argv.includes("--resume")) throw new Error("Use --resume for the original test purchase; do not create another authorization");
  if (process.argv.includes("--resume")) recovery = JSON.parse(readFileSync(recoveryFile, "utf8"));
  else {
    const idem = capability(); const token = capability();
    const headers = { "Content-Type": "application/json", "Idempotency-Key": idem, "PULSE-RECOVERY-TOKEN": token };
    const quote = await call("/verify", { method: "POST", headers, body: JSON.stringify(request) });
    assert.equal(quote.response.status, 402); assert.equal(quote.data.accepts.length, 1);
    assert.equal(quote.data.accepts[0].amount, "10000"); assert.equal(quote.data.accepts[0].network, "eip155:8453");
    assert.equal(quote.data.accepts[0].payTo.toLowerCase(), config.basePayment.payTo.toLowerCase());
    const buyer = new x402Client().register("eip155:8453", new ExactEvmScheme(account));
    const payload = await buyer.createPaymentPayload(decodePaymentRequiredHeader(quote.response.headers.get("PAYMENT-REQUIRED")));
    recovery = { id: quote.data.quote.jobId, token, before, startedAt: Date.now() };
    writeFileSync(recoveryFile, JSON.stringify(recovery));
    const started = await call("/verify", { method: "POST", headers: { ...headers, "ATTESTDNS-QUOTE": quote.data.quote.id,
      "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload) }, body: JSON.stringify(request) });
    assert.equal(started.response.status, 202);
    console.log(JSON.stringify({ jobId: recovery.id, stage: started.data.job.stage, feeUSDC: "0.01" }));
  }
  const headers = { "PULSE-RECOVERY-TOKEN": recovery.token };
  const resumed = await call("/jobs/" + recovery.id + "/resume", { method: "POST", headers });
  let previous = ""; let completed = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    const { data } = await call("/jobs/" + recovery.id, { headers });
    if (data.job.stage !== previous) { previous = data.job.stage; console.log(JSON.stringify({ jobId: recovery.id, stage: previous })); }
    if (previous === "completed") { completed = true; break; }
    if (["failed", "cancelled"].includes(previous)) throw Object.assign(new Error("Acceptance job did not complete"), { code: data.job.error?.code ?? "acceptance_job_failed" });
    if (previous === "reconciling" && attempt % 5 === 0) await call("/jobs/" + recovery.id + "/resume", { method: "POST", headers });
    await new Promise(resolve => setTimeout(resolve, 2500));
  }
  assert.equal(completed, true, "Resume the same job instead of creating another purchase");
  const receipt = (await call("/jobs/" + recovery.id + "/receipt", { headers })).data;
  assert.equal(await verifySdkSignature(receipt.proof), true); assert.equal(receipt.proof.recipient.toLowerCase(), account.address.toLowerCase());
  assert.deepEqual(JSON.parse(receipt.proof.data), {}); assert.equal(receipt.payment.amount, "10000");
  const after = await balances(); assert.equal(after.nonce, recovery.before.nonce, "A buyer wallet transaction was submitted");
  const challenge = (await call("/auth/challenge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet: account.address }) })).data;
  const signature = await account.signMessage({ message: challenge.message });
  const session = (await call("/auth/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet: account.address, nonce: challenge.nonce, signature }) })).data;
  const history = (await call("/history", { headers: { Authorization: "Bearer " + session.token } })).data;
  assert.ok(history.jobs.some(job => job.id === recovery.id));
  const recovered = (await call("/jobs/" + recovery.id + "/receipt", { headers: { Authorization: "Bearer " + session.token } })).data;
  assert.deepEqual(recovered.proof, receipt.proof);
  const output = { receipt, walletEvidence: { before: recovery.before, after, buyerTransactions: 0,
    buyerETHWasZero: BigInt(recovery.before.eth) === 0n, usdcDelta: (BigInt(recovery.before.usdc) - BigInt(after.usdc)).toString() },
    privateWalletHistory: true, sdkSignatureValid: true, feeUSDC: "0.01", completedAt: new Date().toISOString() };
  const serialized = JSON.stringify(output, null, 2);
  for (const name of ["PRIMUS_APP_ID_ATTESTDNS", "PRIMUS_APP_SECRET_ATTESTDNS", "TEST_WALLET_PRIVATE_KEY", "CDP_API_KEY_SECRET"]) {
    const value = environment[name]; if (value?.length > 8 && serialized.includes(value)) throw new Error("Acceptance artifact credential scan failed");
  }
  writeFileSync(new URL("../.pulse/qualification/" + label + ".json", import.meta.url), serialized);
  console.log(JSON.stringify({ jobId: recovery.id, status: "completed", transaction: receipt.payment.transaction,
    buyerTransactions: 0, sdkSignatureValid: true, privateWalletHistory: true, feeUSDC: "0.01" }));
} finally { server?.closeAllConnections(); server?.close(); }
}
main().catch(error => {
  const code = typeof error?.code === "string" && /^[a-z_]{1,80}$/.test(error.code) ? error.code :
    ["JournalError", "AssertionError", "PaymentConfigurationError"].includes(error?.name) ? error.name : "acceptance_failed";
  console.error(JSON.stringify({ status: "failed", code })); process.exitCode = 1;
});
