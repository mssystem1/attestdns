import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";

test("HTTP health, catalog and OpenAPI describe readiness honestly", async context => {
  const server = createApp().listen(0, "127.0.0.1");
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
  const spec = await (await fetch(`${origin}/openapi.json`)).json();
  assert.equal(spec.openapi, "3.1.0");
  assert.equal(spec.paths["/verify"].post.operationId, "verify");
});

test("invalid input and unavailable engine return structured errors without a payment challenge", async context => {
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
