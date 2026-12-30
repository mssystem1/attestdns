import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import { SourcePolicy } from "./sourcePolicy.js";
import { RequestBudget } from "./requestBudget.js";
import { z } from "zod";

const sourcePolicy = () => new SourcePolicy({ resolve: async () => ({
  addresses: [{ address: "93.184.215.14", family: 4, ttl: 30 }], dnssec: "unavailable",
}) });

test("HTTP health, catalog and OpenAPI describe readiness honestly", async context => {
  const server = createApp({ origin: "https://ai-pulse.tech" }).listen(0, "127.0.0.1");
  context.after(() => server.close());
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const health = await fetch(`${origin}/healthz`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.equal((await health.json()).ready, false);
  const catalog = await (await fetch(`${origin}/catalog`)).json();
  assert.deepEqual(catalog.paymentNetworks, []);
  assert.equal(catalog.dynamicUrlsAvailable, false);
  for (const site of ["https://www.ai-pulse.tech", "https://attestdns.vercel.app"]) {
    const response = await fetch(`${origin}/catalog`, { headers: { Origin: site } });
    assert.equal(response.headers.get("access-control-allow-origin"), site);
  }
  const other = await fetch(`${origin}/catalog`, { headers: { Origin: "https://other.example" } });
  assert.equal(other.headers.get("access-control-allow-origin"), null);
  const spec = await (await fetch(`${origin}/openapi.json`)).json();
  assert.equal(spec.openapi, "3.1.0");
  assert.equal(spec.paths["/verify"].post.operationId, "verify");
});

test("invalid input returns structured errors before the engine or payment challenge", async context => {
  let engineCalls = 0;
  const app = createApp({ verify: (_request, response) => { engineCalls++; response.status(204).end(); } });
  const server = app.listen(0, "127.0.0.1");
  context.after(() => server.close());
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const invalid = await fetch(`${origin}/verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get("payment-required"), null);
  assert.equal(engineCalls, 0);
  assert.equal((await invalid.json()).error.paymentState, "not_requested");
  const malformed = await fetch(`${origin}/verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{secret" });
  const failure = await malformed.text();
  assert.equal(malformed.status, 400);
  assert.equal(failure.includes("secret"), false);
});

test("unavailable engine and unexpected failures never disclose internal exception content", async context => {
  const unavailable = createApp({ sourcePolicy: sourcePolicy() }).listen(0, "127.0.0.1");
  const failed = createApp({ sourcePolicy: sourcePolicy(), verify: () => { throw new Error("secret-internal-token"); } }).listen(0, "127.0.0.1");
  context.after(() => { unavailable.close(); failed.close(); });
  await Promise.all([once(unavailable, "listening"), once(failed, "listening")]);
  const body = JSON.stringify({ targetUrl: "https://example.com/data", parsePath: "$.status", recipient: `0x${"1".repeat(40)}` });
  for (const [server, status, code] of [[unavailable, 503, "attestation_unavailable"], [failed, 500, "internal_error"]] as const) {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/verify`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("payment-required"), null);
    const result = await response.json();
    assert.equal(result.error.code, code);
    assert.equal(JSON.stringify(result).includes("secret-internal-token"), false);
  }
});

test("HTTP source validation rejects private destinations without quoting, engine work or leaking incoming credentials", async context => {
  let engineCalls = 0;
  let observedHeaders: unknown;
  const server = createApp({ sourcePolicy: sourcePolicy(), verify: (_request, response) => {
    engineCalls++; observedHeaders = response.locals.preparedSource.headers;
    response.status(204).end();
  } }).listen(0, "127.0.0.1");
  context.after(() => server.close());
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  const post = (targetUrl: string) => fetch("http://127.0.0.1:" + address.port + "/verify", {
    method: "POST", headers: { "Content-Type": "application/json", Cookie: "private-cookie", Authorization: "Bearer private-session", "PAYMENT-SIGNATURE": "private-payment" },
    body: JSON.stringify({ targetUrl, parsePath: "$.status", recipient: "0x" + "1".repeat(40) }),
  });
  for (const target of ["https://127.0.0.1", "https://[::1]", "https://169.254.169.254"]) {
    const response = await post(target);
    assert.equal(response.status, 422);
    assert.equal(response.headers.get("payment-required"), null);
    assert.equal((await response.json()).error.paymentState, "not_requested");
  }
  assert.equal(engineCalls, 0);
  assert.equal((await post("https://example.com/data")).status, 204);
  assert.deepEqual(observedHeaders, { accept: "application/json", "accept-encoding": "identity" });
  assert.equal(engineCalls, 1);
});

test("HTTP preparation rate limits use the socket and release no payment challenge", async context => {
  let engineCalls = 0;
  const server = createApp({
    sourcePolicy: sourcePolicy(), requestBudget: new RequestBudget({ requestsPerWindow: 1, windowMs: 60_000, maxIdentities: 10, now: Date.now }),
    verify: (_request, response) => { engineCalls++; response.status(204).end(); },
  }).listen(0, "127.0.0.1");
  context.after(() => server.close());
  await once(server, "listening");
  for (const [index, status] of [204, 429].entries()) {
    const response = await fetch("http://127.0.0.1:" + (server.address() as AddressInfo).port + "/verify", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": "8.8.8." + index },
      body: JSON.stringify({ targetUrl: "https://example.com", parsePath: "$.status", recipient: "0x" + String(index + 1).repeat(40) }),
    });
    assert.equal(response.status, status);
    if (status === 429) {
      assert.equal(response.headers.get("payment-required"), null);
      assert.equal(response.headers.get("retry-after"), "5");
    }
  }
  assert.equal(engineCalls, 1);
});

test("a raw URL cannot bypass a registered source suspension or trigger a payment challenge", async context => {
  let engineCalls = 0;
  let dnsCalls = 0;
  const policy = new SourcePolicy({
    profiles: [{ id: "records", revision: "1", templateId: "record_status", origin: "https://example.com",
      method: "GET", readOnly: true, inputs: z.object({}).strict(), resolveUrl: () => "https://example.com/lookup",
      allowsUrl: url => url.pathname === "/lookup", suspended: true }],
    resolve: async () => { dnsCalls++; return { addresses: [{ address: "93.184.215.14", family: 4, ttl: 30 }], dnssec: "unavailable" }; },
  });
  const server = createApp({ sourcePolicy: policy, verify: (_request, response) => {
    engineCalls++; response.status(402).setHeader("PAYMENT-REQUIRED", "should-never-be-reached"); response.end();
  } }).listen(0, "127.0.0.1");
  context.after(() => server.close());
  await once(server, "listening");
  const response = await fetch("http://127.0.0.1:" + (server.address() as AddressInfo).port + "/verify", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targetUrl: "https://example.com/lookup", parsePath: "$.status", recipient: "0x" + "1".repeat(40) }),
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("payment-required"), null);
  const payload = await response.json();
  assert.equal(payload.error.code, "source_suspended");
  assert.equal(payload.error.paymentState, "not_requested");
  assert.equal(dnsCalls, 0);
  assert.equal(engineCalls, 0);
});
