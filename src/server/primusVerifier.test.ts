import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { connectVerifier, VerifierError, verifyThroughPrimusContract } from "./primusVerifier.js";
import type { VerifierConfiguration } from "./verifierConfig.js";

async function fixture(context: TestContext, chain: string, code: string, revert = false, unavailable = false) {
  const methods: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const message = JSON.parse(body);
    methods.push(message.method);
    const result: Record<string, string> = { eth_chainId: chain, eth_getCode: code, eth_blockNumber: "0x1234", eth_call: "0x" };
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id,
      ...(message.method === "eth_call" && unavailable ? { error: { code: -32005, message: "private-provider-limit" } } :
        message.method === "eth_call" && revert ? { error: { code: 3, message: "execution reverted: private-provider-diagnostic", data: "0x" } } : { result: result[message.method] }),
    }));
  }).listen(0, "127.0.0.1");
  context.after(() => server.close());
  await once(server, "listening");
  return { url: "http://127.0.0.1:" + (server.address() as AddressInfo).port, methods };
}
const configuration = (rpcUrls: string[]): VerifierConfiguration => ({
  network: "base", chainId: 8453, caip2: "eip155:8453", address: "0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE", rpcUrls,
});
// Structurally valid fixture only. The local RPC below does not perform signature verification.
const artifact = {
  recipient: "0x" + "1".repeat(40),
  request: { url: "https://example.com", header: "{}", method: "GET", body: "" },
  reponseResolve: [{ keyName: "status", parseType: "json", parsePath: "$.status" }],
  data: '{"status":"READY"}', attConditions: "", timestamp: 1_797_757_000,
  additionParams: "", attestors: [{ attestorAddr: "0x" + "2".repeat(40), url: "https://example.com/attestor" }],
  signatures: ["0x" + "1".repeat(130)],
};

test("verifier RPC fallback validates each candidate chain before requesting contract code", async context => {
  const wrong = await fixture(context, "0x1", "0x6001");
  const correct = await fixture(context, "0x2105", "0x6001");
  await connectVerifier(configuration([wrong.url, correct.url]));
  assert.deepEqual(wrong.methods, ["eth_chainId"]);
  assert.deepEqual(correct.methods, ["eth_chainId", "eth_getCode"]);
});
test("verifier configuration rejects wrong-chain and empty-code endpoints", async context => {
  const wrong = await fixture(context, "0x1", "0x6001");
  const empty = await fixture(context, "0x2105", "0x");
  await assert.rejects(connectVerifier(configuration([wrong.url])), error => error instanceof VerifierError && error.code === "verifier_wrong_chain");
  await assert.rejects(connectVerifier(configuration([empty.url])), error => error instanceof VerifierError && error.code === "verifier_code_missing");
});
test("functional verifier call uses eth_call and returns sanitized rejection diagnostics", async context => {
  const rpc = await fixture(context, "0x2105", "0x6001", true);
  await assert.rejects(verifyThroughPrimusContract(configuration([rpc.url]), artifact), error => {
    assert.equal((error as Error).message.includes("private-provider-diagnostic"), false);
    return error instanceof VerifierError && error.code === "verifier_proof_rejected";
  });
  assert.equal(rpc.methods.includes("eth_call"), true);
  assert.equal(rpc.methods.some(method => /send|sign/i.test(method)), false);
});
test("an RPC failure cannot count as successful rejection of a modified proof", async context => {
  const rpc = await fixture(context, "0x2105", "0x6001", false, true);
  await assert.rejects(verifyThroughPrimusContract(configuration([rpc.url]), artifact),
    error => error instanceof VerifierError && error.code === "verifier_rpc_unavailable");
});

test("verification retries a failed contract RPC through an independently checked fallback", async context => {
  const unavailable = await fixture(context, "0x2105", "0x6001", false, true);
  const correct = await fixture(context, "0x2105", "0x6001");
  const result = await verifyThroughPrimusContract(configuration([unavailable.url, correct.url]), artifact);
  assert.equal(result.valid, true);
  assert.equal(result.blockNumber, "4660");
  assert.deepEqual(unavailable.methods, ["eth_chainId", "eth_getCode", "eth_blockNumber", "eth_call"]);
  assert.deepEqual(correct.methods, ["eth_chainId", "eth_getCode", "eth_blockNumber", "eth_call"]);
});

test("a contract rejection never falls through to a second provider", async context => {
  const rejected = await fixture(context, "0x2105", "0x6001", true);
  const other = await fixture(context, "0x2105", "0x6001");
  await assert.rejects(verifyThroughPrimusContract(configuration([rejected.url, other.url]), artifact),
    error => error instanceof VerifierError && error.code === "verifier_proof_rejected");
  assert.deepEqual(other.methods, []);
});

test("cancellation closes an actual pending RPC and never advances to a fallback", async context => {
  let started!: () => void;
  let disconnected!: () => void;
  let calls = 0;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const closed = new Promise<void>(resolve => { disconnected = resolve; });
  const server = createServer((_request, response) => {
    calls++;
    response.once("close", disconnected);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.write('{"jsonrpc":"2.0"');
    started();
  }).listen(0, "127.0.0.1");
  context.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const cancellation = new AbortController();
  const pending = connectVerifier(configuration([url, url]), cancellation.signal);
  await ready;
  cancellation.abort(new Error("private-abort-reason"));
  await assert.rejects(pending, error => error instanceof VerifierError && error.code === "verifier_cancelled");
  await closed;
  assert.equal(calls, 1);
});
