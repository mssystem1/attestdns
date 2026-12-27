import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { verifyRequestSchema } from "../shared/contracts.js";
import { createApp } from "./app.js";
import { createSourceDnsResolver, sourceDnsEndpoint, SourceDnsError } from "./dohResolver.js";
import { SourcePolicy, SourcePolicyError } from "./sourcePolicy.js";

const owner = "0x" + "1".repeat(40);
const input = (targetUrl = "https://example.com/record?customer=private-customer") =>
  verifyRequestSchema.parse({ targetUrl, parsePath: "$.status", recipient: owner });
const answer = (type: number, options: { secure?: boolean; data?: string; status?: number } = {}) => ({
  Status: options.status ?? 0, TC: false, AD: options.secure ?? true, CD: false,
  Question: [{ name: "example.com.", type }],
  Answer: options.status ? [] : [{ name: "example.com.", type, TTL: 300,
    data: options.data ?? (type === 1 ? "93.184.215.14" : "2606:4700:4700::1111") }],
});
const dnsCode = (expected: string) => (error: unknown) => error instanceof SourceDnsError && error.code === expected;
const sourceCode = (expected: string) => (error: unknown) => error instanceof SourcePolicyError && error.code === expected;

async function listen(context: TestContext, handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  context.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}
async function fixture(context: TestContext, responseForType = (type: number): unknown => answer(type)) {
  const requests: { url: URL; init?: RequestInit }[] = [];
  const origin = await listen(context, (request, response) => {
    const url = new URL(request.url!, "http://fixture.invalid");
    response.setHeader("Content-Type", "application/dns-json");
    response.end(JSON.stringify(responseForType(url.searchParams.get("type") === "A" ? 1 : 28)));
  });
  const fetcher = (async (target, init) => {
    const url = new URL(String(target));
    requests.push({ url, init });
    return fetch(origin + url.search, init);
  }) as typeof fetch;
  return { requests, resolve: createSourceDnsResolver({ fetch: fetcher, now: () => 0 }) };
}

test("real HTTP DNS adapter queries both families at the fixed endpoint with hostname-only data", async context => {
  const provider = await fixture(context);
  const result = await new SourcePolicy({ resolve: provider.resolve }).prepare(input());
  assert.equal(result.dnssec, "secure");
  assert.deepEqual(result.addresses.map(item => item.family), [4, 6]);
  assert.equal(provider.requests.length, 2);
  for (const request of provider.requests) {
    assert.equal(request.url.origin + request.url.pathname, sourceDnsEndpoint);
    assert.equal(request.url.searchParams.get("name"), "example.com");
    assert.equal(request.url.searchParams.get("cd"), "0");
    assert.equal(request.url.searchParams.get("do"), "1");
    assert.equal(request.url.href.includes("private-customer"), false);
    assert.deepEqual(request.init!.headers, { Accept: "application/dns-json" });
    assert.equal(request.init!.redirect, "error");
    assert.equal(request.init!.cache, "no-store");
    assert.equal(request.init!.credentials, "omit");
  }
});

test("only website reports carry the filter evidence from the resolver", async context => {
  const provider = await fixture(context);
  const policy = new SourcePolicy({ resolve: provider.resolve });
  const website = await policy.prepare(verifyRequestSchema.parse({ targetUrl: "https://example.com/", reportType: "website", recipient: owner }));
  assert.equal(website.malwareFilter, "cloudflare");
  assert.equal(Object.hasOwn(await policy.prepare(input()), "malwareFilter"), false);
});

test("unsigned DNS remains distinct from a failed required DNSSEC check", async context => {
  const provider = await fixture(context, type => answer(type, { secure: false }));
  assert.equal((await new SourcePolicy({ resolve: provider.resolve }).prepare(input())).dnssec, "insecure");
  const policy = new SourcePolicy({ resolve: provider.resolve, profiles: [{
    id: "signed-source", revision: "1", origin: "https://example.com", method: "GET", readOnly: true,
    inputs: z.object({}).strict(), resolveUrl: () => "https://example.com/record", allowsUrl: () => true, requireDnssec: true,
  }] });
  await assert.rejects(policy.prepare(input()), sourceCode("source_dnssec_failed"));
});

test("a domain-security block fails the API before quoting, payment work or Primus execution", async context => {
  const provider = await fixture(context, type => answer(type, { secure: false, data: type === 1 ? "0.0.0.0" : "::" }));
  let engineCalls = 0;
  const server = createApp({ sourcePolicy: new SourcePolicy({ resolve: provider.resolve }),
    verify: (_request, response) => { engineCalls++; response.status(204).end(); },
  }).listen(0, "127.0.0.1");
  context.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const response = await fetch("http://127.0.0.1:" + (server.address() as AddressInfo).port + "/verify", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "private-api-session", Cookie: "private-cookie" }, body: JSON.stringify(input()),
  });
  assert.equal(response.status, 422);
  assert.equal(response.headers.get("payment-required"), null);
  const body = await response.json();
  assert.equal(body.error.code, "source_domain_blocked");
  assert.equal(body.error.paymentState, "not_requested");
  assert.equal(engineCalls, 0);
  for (const value of ["private-customer", "private-api-session", "private-cookie"]) assert.equal(JSON.stringify(body).includes(value), false);
  assert.ok(provider.requests.every(request => request.url.hostname === "security.cloudflare-dns.com"));
});

test("SERVFAIL cannot be accepted through a healthy family or an unfiltered fallback", async context => {
  const provider = await fixture(context, type => type === 1 ? answer(type, { status: 2, secure: false }) : answer(type));
  await assert.rejects(new SourcePolicy({ resolve: provider.resolve }).prepare(input()), sourceCode("source_dns_failed"));
  assert.equal(provider.requests.length, 2);
});

test("one NODATA family is allowed but NXDOMAIN and contradictory existence answers fail", async context => {
  const ipv6 = await fixture(context, type => type === 1 ? { ...answer(type), Answer: [] } : answer(type));
  assert.deepEqual((await ipv6.resolve("example.com", new AbortController().signal)).addresses.map(item => item.family), [6]);
  for (const allMissing of [true, false]) {
    const provider = await fixture(context, type => allMissing || type === 28 ? answer(type, { status: 3 }) : answer(type));
    await assert.rejects(provider.resolve("example.com", new AbortController().signal), dnsCode("unavailable"));
  }
});

test("private and mixed DNS answers remain rejected by the existing destination policy", async context => {
  for (const forbidden of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "224.0.0.1"]) {
    const provider = await fixture(context, type => type === 1 ? { ...answer(type), Answer: [
      ...answer(type).Answer, { name: "example.com.", type, TTL: 30, data: forbidden },
    ] } : answer(type));
    await assert.rejects(new SourcePolicy({ resolve: provider.resolve }).prepare(input()), sourceCode("source_forbidden_destination"));
  }
});

test("CNAME chains preserve the shortest TTL and reject cycles or unrelated address records", async context => {
  const provider = await fixture(context, type => ({ ...answer(type), Answer: [
    { name: "example.com.", type: 5, TTL: 5, data: "edge.example.net." },
    { ...answer(type).Answer[0], name: "edge.example.net." },
  ] }));
  assert.deepEqual((await provider.resolve("example.com", new AbortController().signal)).addresses.map(item => item.ttl), [5, 5]);
  for (const cycle of [true, false]) {
    const rejected = await fixture(context, type => ({ ...answer(type), Answer: cycle ? [
      { name: "example.com.", type: 5, TTL: 30, data: "edge.example.net." },
      { name: "edge.example.net.", type: 5, TTL: 30, data: "example.com." },
    ] : [{ ...answer(type).Answer[0], name: "unrelated.example.net." }] }));
    await assert.rejects(rejected.resolve("example.com", new AbortController().signal), dnsCode("unavailable"));
  }
});

test("truncated, unchecked, mismatched and malformed DNS responses fail without raw diagnostics", async context => {
  for (const change of [
    { TC: true }, { CD: true }, { AD: undefined }, { Question: [{ name: "private-resolver-diagnostic.example", type: 1 }] },
    { Answer: [{ name: "example.com.", type: 1, TTL: -1, data: "private-resolver-diagnostic" }] },
  ]) {
    const provider = await fixture(context, type => ({ ...answer(type), ...change }));
    await assert.rejects(provider.resolve("example.com", new AbortController().signal), error => {
      assert.equal((error as Error).message.includes("private-resolver-diagnostic"), false);
      return dnsCode("unavailable")(error);
    });
  }
});

test("resolver response limits apply to streamed bytes and require supported JSON", async context => {
  for (const [body, mime] of [[" ".repeat(65_537), "application/dns-json"], ["{private-diagnostic", "application/json"], ["{}", "text/html"]]) {
    const origin = await listen(context, (_request, response) => { response.setHeader("Content-Type", mime); response.end(body); });
    const resolve = createSourceDnsResolver({ fetch: ((_url, init) => fetch(origin, init)) as typeof fetch });
    await assert.rejects(resolve("example.com", new AbortController().signal), dnsCode("unavailable"));
  }
});

test("DNS API redirects are not followed to another service", async context => {
  let destinationCalls = 0;
  const destination = await listen(context, (_request, response) => { destinationCalls++; response.end("unexpected"); });
  const origin = await listen(context, (_request, response) => { response.writeHead(302, { Location: destination }); response.end(); });
  const resolve = createSourceDnsResolver({ fetch: ((_url, init) => fetch(origin, init)) as typeof fetch });
  await assert.rejects(resolve("example.com", new AbortController().signal), dnsCode("unavailable"));
  assert.equal(destinationCalls, 0);
});

test("a resolver deadline aborts both pending requests even when a fetch implementation stalls", async () => {
  let aborted = 0;
  const resolve = createSourceDnsResolver({ timeoutMs: 30, fetch: (async (_url, init) => {
    init!.signal!.addEventListener("abort", () => { aborted++; }, { once: true });
    return new Promise<Response>(() => undefined);
  }) as typeof fetch });
  await assert.rejects(resolve("example.com", new AbortController().signal), dnsCode("timeout"));
  assert.equal(aborted, 2);
});

test("cancellation closes actual pending HTTP work and frees the source preparation slot", async context => {
  let entered!: () => void;
  let allClosed!: () => void;
  let count = 0;
  let closed = 0;
  let respond = false;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const stopped = new Promise<void>(resolve => { allClosed = resolve; });
  const origin = await listen(context, (request, response) => {
    if (respond) {
      const type = new URL(request.url!, "http://fixture.invalid").searchParams.get("type") === "A" ? 1 : 28;
      response.setHeader("Content-Type", "application/dns-json"); response.end(JSON.stringify(answer(type))); return;
    }
    response.once("close", () => { if (++closed === 2) allClosed(); });
    if (++count === 2) entered();
  });
  const resolve = createSourceDnsResolver({ fetch: ((url, init) => fetch(origin + new URL(String(url)).search, init)) as typeof fetch });
  const policy = new SourcePolicy({ resolve, maxConcurrent: 1 });
  const controller = new AbortController();
  const pending = policy.prepare(input(), controller.signal);
  await started;
  controller.abort();
  await assert.rejects(pending, sourceCode("source_cancelled"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([stopped, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Pending DNS connections did not close")), 1000); })]); }
  finally { clearTimeout(timer); }
  respond = true;
  assert.equal((await policy.prepare(input())).addresses.length, 2);
});

test("an already cancelled lookup sends nothing and elapsed query time cannot extend an expired answer", async () => {
  let calls = 0;
  let clock = 0;
  const resolve = createSourceDnsResolver({ now: () => clock, fetch: (async url => {
    const type = new URL(String(url)).searchParams.get("type") === "A" ? 1 : 28;
    if (++calls === 2) clock = 2500;
    return Response.json({ ...answer(type), Answer: [{ ...answer(type).Answer[0], TTL: 2 }] });
  }) as typeof fetch });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(resolve("example.com", controller.signal), dnsCode("cancelled"));
  assert.equal(calls, 0);
  assert.deepEqual((await resolve("example.com", new AbortController().signal)).addresses.map(item => item.ttl), [0, 0]);
});
