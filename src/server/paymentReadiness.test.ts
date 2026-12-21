import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { jwtVerify } from "jose";
import { readBaseProviderConfiguration, type BaseProviderConfiguration } from "./paymentConfig.js";
import { probeBasePaymentProvider } from "./paymentReadiness.js";

const keys = generateKeyPairSync("ed25519");
const privateJwk = keys.privateKey.export({ format: "jwk" });
const secret = Buffer.concat([Buffer.from(privateJwk.d!, "base64url"), Buffer.from(privateJwk.x!, "base64url")]).toString("base64");
const base = readBaseProviderConfiguration({ CDP_API_KEY_ID: "fixture-key-id", CDP_API_KEY_SECRET: secret });
const supported = {
  kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:8453" }],
  signers: { "eip155:*": ["0x" + "1".repeat(40)] },
};
const word = (value: number) => "0x" + value.toString(16).padStart(64, "0");

async function listen(context: TestContext, handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  context.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

interface RpcMessage { method: string; id: number; params: unknown[] }
async function rpc(context: TestContext, result?: (message: RpcMessage) => unknown) {
  const messages: RpcMessage[] = [];
  const url = await listen(context, async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const message: RpcMessage = JSON.parse(body);
    messages.push(message);
    const normal = message.method === "eth_chainId" ? "0x2105" : message.method === "eth_getCode" ? "0x6000" :
      (message.params[0] as { data: string })?.data === "0x313ce567" ? word(6) : word(0);
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: result ? result(message) : normal }));
  });
  return { url, messages };
}

async function facilitator(context: TestContext, body: unknown = supported, status = 200) {
  const requests: { method: string; path: string; authorization?: string }[] = [];
  const url = await listen(context, (request, response) => {
    requests.push({ method: request.method!, path: request.url!, authorization: request.headers.authorization });
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  });
  return { url: url + "/x402", requests };
}

// Local servers replace trusted provider URLs only inside these tests; production configuration rejects them.
const configuration = (rpcUrls: string[], facilitatorUrl: string): BaseProviderConfiguration => ({
  ...base, rpcUrls, facilitatorUrl: facilitatorUrl as BaseProviderConfiguration["facilitatorUrl"],
});

test("provider qualification checks Base/native USDC and signs only the read-only supported request", async context => {
  const chain = await rpc(context);
  const provider = await facilitator(context);
  const result = await probeBasePaymentProvider(configuration([chain.url], provider.url));
  assert.equal(result.checksPass, true);
  assert.deepEqual(chain.messages.map(message => message.method), ["eth_chainId", "eth_getCode", "eth_call", "eth_call"]);
  assert.equal(chain.messages[1].params[0], base.asset.address);
  assert.deepEqual(provider.requests.map(request => [request.method, request.path]), [["GET", "/x402/supported"]]);
  const authorization = provider.requests[0].authorization!;
  assert.ok(authorization.startsWith("Bearer "));
  const jwt = await jwtVerify(authorization.slice(7), keys.publicKey, { issuer: "cdp", subject: "fixture-key-id", algorithms: ["EdDSA"] });
  assert.deepEqual(jwt.payload.uris, ["GET " + new URL(provider.url).host + "/x402/supported"]);
  assert.equal(Number(jwt.payload.exp) - Number(jwt.payload.iat), 120);
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(JSON.stringify(result).includes(authorization), false);
  assert.equal(result.facilitator.ok && result.facilitator.signerCount, 1);
});

test("each RPC fallback must identify Base before any asset or authorization lookup", async context => {
  const wrong = await rpc(context, () => "0x1");
  const correct = await rpc(context);
  const provider = await facilitator(context);
  const result = await probeBasePaymentProvider(configuration([wrong.url, correct.url], provider.url));
  assert.equal(result.checksPass, true);
  assert.deepEqual(wrong.messages.map(message => message.method), ["eth_chainId"]);
  const rejected = await probeBasePaymentProvider(configuration([wrong.url], provider.url));
  assert.deepEqual(rejected.rpc, { ok: false, code: "payment_rpc_wrong_chain" });
  assert.equal(rejected.checksPass, false);
});

test("missing bytecode, wrong decimals and absent authorizationState fail asset readiness", async context => {
  const provider = await facilitator(context);
  for (const [method, data, value, code] of [
    ["eth_getCode", undefined, "0x", "payment_asset_code_missing"],
    ["eth_call", "0x313ce567", word(18), "payment_asset_decimals_mismatch"],
    ["eth_call", "authorization", "0x", "payment_asset_eip3009_unavailable"],
  ] as const) {
    const chain = await rpc(context, message => {
      const selector = (message.params[0] as { data?: string })?.data;
      if (message.method === method && (data === undefined || selector === data || (data === "authorization" && selector !== "0x313ce567"))) return value;
      return message.method === "eth_chainId" ? "0x2105" : message.method === "eth_getCode" ? "0x6000" : word(6);
    });
    const result = await probeBasePaymentProvider(configuration([chain.url], provider.url));
    assert.deepEqual(result.rpc, { ok: false, code });
    assert.equal(result.checksPass, false);
  }
});

test("v1, a different network, a different scheme and missing valid signers never pass facilitator readiness", async context => {
  const chain = await rpc(context);
  for (const body of [
    { ...supported, kinds: [{ x402Version: 1, scheme: "exact", network: "eip155:8453" }] },
    { ...supported, kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:42161" }] },
    { ...supported, kinds: [{ x402Version: 2, scheme: "other", network: "eip155:8453" }] },
    { ...supported, signers: {} },
    { ...supported, signers: { "eip155:*": ["0x" + "0".repeat(40)] } },
    { ...supported, signers: { "eip155:*": ["private-provider-diagnostic"] } },
  ]) {
    const provider = await facilitator(context, body);
    const result = await probeBasePaymentProvider(configuration([chain.url], provider.url));
    assert.equal(result.facilitator.ok, false);
    assert.equal(result.checksPass, false);
    assert.equal(JSON.stringify(result).includes("private-provider-diagnostic"), false);
  }
});

test("facilitator authentication failure returns a stable code without the response payload", async context => {
  const chain = await rpc(context);
  const provider = await facilitator(context, { error: "private-provider-diagnostic" }, 401);
  const result = await probeBasePaymentProvider(configuration([chain.url], provider.url));
  assert.deepEqual(result.facilitator, { ok: false, code: "facilitator_auth_denied" });
  assert.equal(result.rpc.ok, true);
  assert.equal(JSON.stringify(result).includes("private-provider-diagnostic"), false);
});

test("provider redirects are rejected without forwarding a CDP authorization", async context => {
  const chain = await rpc(context);
  let destinationCalls = 0;
  const destination = await listen(context, (_request, response) => { destinationCalls++; response.end("unexpected"); });
  const provider = await listen(context, (_request, response) => {
    response.writeHead(302, { Location: destination + "/private-provider-diagnostic" }); response.end();
  });
  const result = await probeBasePaymentProvider(configuration([chain.url], provider));
  assert.deepEqual(result.facilitator, { ok: false, code: "provider_unavailable" });
  assert.equal(destinationCalls, 0);
  assert.equal(JSON.stringify(result).includes(destination), false);
});

test("oversized, malformed and non-JSON provider responses fail within a bounded body budget", async context => {
  const chain = await rpc(context);
  for (const [body, contentType] of [
    [" ".repeat(262_145), "application/json"], ["{private-provider-diagnostic", "application/json"], ["{}", "text/html"],
  ]) {
    const provider = await listen(context, (_request, response) => { response.setHeader("Content-Type", contentType); response.end(body); });
    const result = await probeBasePaymentProvider(configuration([chain.url], provider));
    assert.deepEqual(result.facilitator, { ok: false, code: "provider_response_invalid" });
  }
});

test("deadline returns completed independent checks and cancels a stalled provider request", async context => {
  const chain = await rpc(context);
  const provider = await listen(context, () => undefined);
  const started = Date.now();
  const result = await probeBasePaymentProvider(configuration([chain.url], provider), { timeoutMs: 500 });
  assert.equal(result.rpc.ok, true);
  assert.deepEqual(result.facilitator, { ok: false, code: "provider_timeout" });
  assert.ok(Date.now() - started < 2500);
});

test("cancellation reaches pending provider requests and an already cancelled probe sends no requests", async () => {
  const controller = new AbortController();
  let calls = 0;
  let aborted = 0;
  let entered!: () => void;
  const requestStarted = new Promise<void>(resolve => { entered = resolve; });
  const stalled = (async (_url: unknown, init?: RequestInit) => {
    calls++; entered();
    init!.signal!.addEventListener("abort", () => { aborted++; }, { once: true });
    return new Promise<Response>(() => undefined);
  }) as typeof fetch;
  const pending = probeBasePaymentProvider(base, { signal: controller.signal, fetch: stalled });
  await requestStarted;
  controller.abort();
  const result = await pending;
  assert.deepEqual(result.rpc, { ok: false, code: "provider_cancelled" });
  assert.deepEqual(result.facilitator, { ok: false, code: "provider_cancelled" });
  assert.ok(aborted > 0);
  calls = 0;
  const cancelled = await probeBasePaymentProvider(base, { signal: controller.signal, fetch: stalled });
  assert.equal(cancelled.checksPass, false);
  assert.equal(calls, 0);
});
