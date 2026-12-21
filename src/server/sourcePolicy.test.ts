import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { verifyRequestSchema } from "../shared/contracts.js";
import { canonicalSourceUrl, isPublicDestination, SourcePolicy, SourcePolicyError, type DnsAnswer, type SourceProfile } from "./sourcePolicy.js";

const owner = "0x" + "1".repeat(40);
const input = (overrides: Record<string, unknown> = {}) => verifyRequestSchema.parse({
  targetUrl: "https://example.com/record?id=1042", recipient: owner, parsePath: "$.status", ...overrides,
});
const publicAnswer = (): DnsAnswer => ({
  addresses: [{ address: "93.184.215.14", family: 4, ttl: 30 }, { address: "2606:4700:4700::1111", family: 6, ttl: 60 }],
  dnssec: "unavailable",
});
const code = (expected: string) => (error: unknown) => error instanceof SourcePolicyError && error.code === expected;

test("canonicalization preserves meaningful source path/query bytes and accepts explicit HTTPS 443", () => {
  const url = canonicalSourceUrl("HTTPS://Example.COM:443/A%2Fb?b=2&a=%2b&a=+&empty=");
  assert.equal(url.href, "https://example.com/A%2Fb?b=2&a=%2b&a=+&empty=");
  assert.equal(canonicalSourceUrl("https://bücher.de/").hostname, "xn--bcher-kva.de");
});

test("ambiguous URLs, alternate ports, credentials and dot segments fail before DNS", () => {
  for (const url of [
    "http://example.com", "file:///etc/passwd", " https://example.com", "https://example.com/#",
    "https://name:password@example.com", "https://@example.com", "https://example.com:444",
    "https://example.com:0443", "https://example.com:", "https://example.com./", "https://exam%70le.com",
    "https://example.com\\@other.com", "https://example.com/\r\nx", "https://example.com/a/../b",
    "https://example.com/%0d%0ax", "https://example.com/?id=%00",
    "https://example.com/a/.%2e/b", "https://0x5db8d70e", "https://1572398862", "https://127.1",
    "https://localhost", "https://source.home.arpa", "https://source.local", "https://source.onion",
  ]) assert.throws(() => canonicalSourceUrl(url), error => error instanceof SourcePolicyError, url);
  assert.throws(() => canonicalSourceUrl("https://example.com/?api_key=do-not-echo"), code("source_credentials_in_url"));
});

test("IPv4/IPv6 destination policy rejects metadata, special-use and translation ranges", () => {
  for (const address of [
    "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1",
    "192.168.1.1", "192.0.0.1", "192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.1",
    "224.0.0.1", "240.0.0.1", "255.255.255.255", "::", "::1", "fc00::1", "fe80::1", "ff02::1",
    "::ffff:93.184.215.14", "64:ff9b::a00:1", "64:ff9b:1::a00:1", "2001:db8::1",
    "2002:5db8:d70e::1", "2001::1", "3fff::1", "4000::1", "fe80::1%eth0", "0127.0.0.1",
  ]) assert.equal(isPublicDestination(address), false, address);
  for (const address of ["93.184.215.14", "8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888"]) {
    assert.equal(isPublicDestination(address), true, address);
  }
});

test("all DNS addresses must be public, including mixed families and inconsistent answers", async () => {
  for (const answer of [
    { ...publicAnswer(), addresses: [...publicAnswer().addresses, { address: "127.0.0.1", family: 4 as const, ttl: 30 }] },
    { ...publicAnswer(), addresses: [{ address: "fc00::1", family: 6 as const, ttl: 30 }] },
    { ...publicAnswer(), addresses: [{ address: "93.184.215.14", family: 6 as const, ttl: 30 }] },
  ]) {
    await assert.rejects(new SourcePolicy({ resolve: async () => answer }).prepare(input()), code("source_forbidden_destination"));
  }
  await assert.rejects(new SourcePolicy({ resolve: async () => ({ addresses: [], dnssec: "unavailable" }) }).prepare(input()), code("source_dns_failed"));
});

test("request binding includes exact URL, claims, owner and source-policy revision", async () => {
  const policy = new SourcePolicy({ resolve: async () => publicAnswer(), now: () => 1000 });
  const prepared = await policy.prepare(input());
  assert.equal(prepared.destinationExpiresAt, 31_000);
  assert.equal(prepared.redirectPolicy, "reject");
  assert.deepEqual(prepared.headers, { accept: "application/json", "accept-encoding": "identity" });
  assert.equal(Object.isFrozen(prepared), true);
  assert.equal(Object.isFrozen(prepared.claims[0]), true);
  assert.equal(prepared.requestHash, (await policy.prepare(input())).requestHash);
  for (const changed of [
    input({ targetUrl: "https://example.com/record?id=1043" }), input({ parsePath: "$.balance" }),
    input({ recipient: "0x" + "2".repeat(40) }), input({ verifierNetwork: "eip155:8453" }),
  ]) assert.notEqual(prepared.requestHash, (await policy.prepare(changed)).requestHash);
});

const profile: SourceProfile = {
  id: "records", revision: "1", templateId: "record_status", origin: "https://example.com",
  method: "POST", readOnly: true, inputs: z.object({ id: z.string().regex(/^[A-Z0-9-]{1,32}$/) }).strict(),
  resolveUrl: () => "https://example.com/lookup", allowsUrl: url => url.pathname === "/lookup",
  body: values => JSON.stringify({ id: values.id }), headers: { "content-type": "application/json" },
};
const templateRequest = () => input({
  targetUrl: undefined, templateId: "record_status", method: "POST", inputs: { id: "S-1042" },
});

test("read-only POST requires a registered profile with bounded inputs, origin and body", async () => {
  const policy = new SourcePolicy({ profiles: [profile], resolve: async () => publicAnswer() });
  const prepared = await policy.prepare(templateRequest());
  assert.equal(prepared.body, '{"id":"S-1042"}');
  assert.equal(prepared.profileRevision, "1");
  const v2 = await new SourcePolicy({ profiles: [{ ...profile, revision: "2" }], resolve: async () => publicAnswer() }).prepare(templateRequest());
  assert.notEqual(v2.requestHash, prepared.requestHash);
  await assert.rejects(policy.prepare(input({ method: "POST", sourceProfileId: "unknown" })), code("source_profile_required"));
  await assert.rejects(policy.prepare(input({ targetUrl: undefined, templateId: "unknown" })), code("source_template_unavailable"));
  await assert.rejects(policy.prepare(input({ inputs: { unexpected: "value" } })), code("source_invalid_inputs"));
  await assert.rejects(policy.prepare({ ...templateRequest(), inputs: { id: "https://other.com" } }), code("source_invalid_inputs"));
  await assert.rejects(new SourcePolicy({ profiles: [{ ...profile, resolveUrl: () => "https://other.com/lookup" }] }).prepare(templateRequest()), code("source_profile_required"));
});

test("suspended sources, secret headers and unverifiable DNSSEC never proceed", async () => {
  for (const [change, expected] of [
    [{ suspended: true }, "source_suspended"],
    [{ headers: { Authorization: "do-not-echo" } }, "source_profile_required"],
    [{ requireDnssec: true }, "source_dnssec_failed"],
  ] as const) {
    const policy = new SourcePolicy({ profiles: [{ ...profile, ...change }], resolve: async () => publicAnswer() });
    await assert.rejects(policy.prepare(templateRequest()), code(expected));
  }
  const secure = new SourcePolicy({ profiles: [{ ...profile, requireDnssec: true }], resolve: async () => ({ ...publicAnswer(), dnssec: "secure" }) });
  assert.equal((await secure.prepare(templateRequest())).dnssec, "secure");
  await assert.rejects(new SourcePolicy({ resolve: async () => ({ ...publicAnswer(), dnssec: "bogus" }) }).prepare(input()), code("source_dnssec_failed"));
});

test("a registered source suspension cannot be bypassed through its URL or an active profile alias", async () => {
  let resolutions = 0;
  const registered: SourceProfile = { ...profile, method: "GET", inputs: z.object({}).strict(), suspended: true };
  const alias: SourceProfile = { ...registered, id: "alias", templateId: "alias_status", suspended: false };
  const policy = new SourcePolicy({ profiles: [registered, alias], resolve: async () => { resolutions++; return publicAnswer(); } });
  for (const request of [
    input({ targetUrl: "https://example.com/lookup" }),
    input({ targetUrl: "https://example.com/%6cookup" }),
    input({ targetUrl: "https://example.com/other" }),
    input({ targetUrl: "https://example.com/lookup", sourceProfileId: "alias" }),
    input({ targetUrl: undefined, templateId: "alias_status" }),
  ]) await assert.rejects(policy.prepare(request), code("source_suspended"));
  assert.equal(resolutions, 0);
  await policy.prepare(input({ targetUrl: "https://another.example/lookup" }));
  assert.equal(resolutions, 1);
});

test("DNSSEC requirements apply to a registered URL even when no template or an alias is selected", async () => {
  const registered: SourceProfile = { ...profile, method: "GET", inputs: z.object({}).strict(), requireDnssec: true };
  const alias: SourceProfile = { ...registered, id: "alias", templateId: "alias_status", requireDnssec: false };
  const policy = new SourcePolicy({ profiles: [registered, alias], resolve: async () => publicAnswer() });
  for (const request of [
    input({ targetUrl: "https://example.com/lookup" }),
    input({ targetUrl: "https://example.com/%6cookup" }),
    input({ targetUrl: "https://example.com/other" }),
    input({ targetUrl: "https://example.com/lookup", sourceProfileId: "alias" }),
    input({ targetUrl: undefined, templateId: "alias_status" }),
  ]) await assert.rejects(policy.prepare(request), code("source_dnssec_failed"));
});

test("registered source origins are canonicalized and malformed origin settings fail without exposing them", async () => {
  const registered: SourceProfile = { ...profile, origin: "HTTPS://EXAMPLE.COM:443", method: "GET", inputs: z.object({}).strict(), suspended: true };
  const policy = new SourcePolicy({ profiles: [registered], resolve: async () => publicAnswer() });
  await assert.rejects(policy.prepare(input({ targetUrl: "https://example.com/other" })), code("source_suspended"));
  for (const origin of ["https://example.com/path", "https://example.com/?id=private-value", "https://private-value@example.com"])
    assert.throws(() => new SourcePolicy({ profiles: [{ ...registered, origin }] }), error => {
      assert.match((error as Error).message, /valid HTTPS origin/);
      assert.equal((error as Error).message.includes("private-value"), false);
      return true;
    });
});

test("a source suspended while DNS is pending is rejected before request preparation completes", async () => {
  let suspended = false;
  const registered: SourceProfile = { ...profile, method: "GET", inputs: z.object({}).strict(), get suspended() { return suspended; } };
  const policy = new SourcePolicy({ profiles: [registered], resolve: async () => { suspended = true; return publicAnswer(); } });
  await assert.rejects(policy.prepare(input({ targetUrl: "https://example.com/lookup" })), code("source_suspended"));
});

test("canonical source rule revisions and DNSSEC requirements are bound even for raw URL requests", async () => {
  const registered: SourceProfile = { ...profile, method: "GET", inputs: z.object({}).strict(), requireDnssec: true };
  const alias: SourceProfile = { ...registered, id: "alias", templateId: "alias_status", requireDnssec: false };
  const request = input({ targetUrl: "https://example.com/lookup" });
  const resolve = async (): Promise<DnsAnswer> => ({ ...publicAnswer(), dnssec: "secure" });
  const result = await new SourcePolicy({ profiles: [registered, alias], resolve }).prepare(request);
  const reordered = await new SourcePolicy({ profiles: [alias, registered], resolve }).prepare(request);
  assert.equal(result.requestHash, reordered.requestHash);
  assert.deepEqual(result.sourceRules, [
    { id: "alias", revision: "1", requireDnssec: false }, { id: "records", revision: "1", requireDnssec: true },
  ]);
  assert.equal(Object.isFrozen(result.sourceRules), true);
  assert.equal(Object.isFrozen(result.sourceRules[0]), true);
  for (const change of [{ revision: "2" }, { requireDnssec: false }]) {
    const changed = await new SourcePolicy({ profiles: [{ ...registered, ...change }, alias], resolve }).prepare(request);
    assert.notEqual(changed.requestHash, result.requestHash);
  }
});

test("DNS is checked anew per preparation and private rebinding answers are rejected", async () => {
  let calls = 0;
  const policy = new SourcePolicy({ resolve: async () => ++calls === 1 ? publicAnswer() : {
    addresses: [{ address: "169.254.169.254", family: 4, ttl: 0 }], dnssec: "unavailable",
  } });
  await policy.prepare(input());
  await assert.rejects(policy.prepare(input()), code("source_forbidden_destination"));
  assert.equal(calls, 2);
});

test("cancellation and timeout cancel DNS work and free the preparation concurrency budget", async () => {
  let cancelled = 0;
  let hang = true;
  const policy = new SourcePolicy({ timeoutMs: 20, maxConcurrent: 1, resolve: async (_host, signal) => {
    if (!hang) return publicAnswer();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => { cancelled++; reject(signal.reason); }, { once: true }));
  } });
  const controller = new AbortController();
  const first = policy.prepare(input(), controller.signal);
  await assert.rejects(policy.prepare(input()), code("source_busy"));
  controller.abort();
  await assert.rejects(first, code("source_cancelled"));
  await assert.rejects(policy.prepare(input()), code("source_timeout"));
  assert.equal(cancelled, 2);
  hang = false;
  await policy.prepare(input());
});

test("resolver failures are replaced with stable redacted messages", async () => {
  const policy = new SourcePolicy({ resolve: async () => { throw new Error("secret-token-in-resolver-diagnostics"); } });
  await assert.rejects(policy.prepare(input()), error => {
    assert.equal((error as Error).message.includes("secret-token"), false);
    return code("source_dns_failed")(error);
  });
});

test("source and verified-owner limits are acquired atomically before DNS", async () => {
  const firstOwner = "0x" + "ab".repeat(20);
  const secondOwner = "0x" + "cd".repeat(20);
  const resolved: string[] = [];
  let finishFirst!: (answer: DnsAnswer) => void;
  let hold = true;
  const policy = new SourcePolicy({ maxConcurrent: 4, maxConcurrentPerSource: 1, maxConcurrentPerOwner: 1,
    resolve: async hostname => {
      resolved.push(hostname);
      if (hostname === "example.com" && hold) return new Promise<DnsAnswer>(resolve => { finishFirst = resolve; });
      return publicAnswer();
    },
  });
  const first = policy.prepare(input(), undefined, { verifiedOwner: firstOwner });
  const other = input({ targetUrl: "https://other.example/record" });
  // Another path or recipient on the same origin does not bypass its limit.
  await assert.rejects(policy.prepare(input({ targetUrl: "https://example.com/other", recipient: secondOwner }), undefined,
    { verifiedOwner: secondOwner }), code("source_busy"));
  // Identity comes from server context, not from the untrusted receipt recipient or its case.
  await assert.rejects(policy.prepare({ ...other, recipient: secondOwner }, undefined,
    { verifiedOwner: "0x" + "AB".repeat(20) }), code("source_busy"));
  assert.deepEqual(resolved, ["example.com"]);
  // Neither rejected acquisition leaked a slot for this owner or destination.
  await policy.prepare(other, undefined, { verifiedOwner: secondOwner });
  // An anonymous caller's recipient is not treated as an authenticated identity.
  await policy.prepare(other);
  hold = false;
  finishFirst(publicAnswer());
  await first;
  await policy.prepare(input(), undefined, { verifiedOwner: firstOwner });
});

test("all source preparation slots are released on abort, deadline and DNS failure", async () => {
  let behavior: "hang" | "fail" | "success" = "hang";
  const policy = new SourcePolicy({ timeoutMs: 30, maxConcurrent: 1, maxConcurrentPerSource: 1, maxConcurrentPerOwner: 1,
    resolve: async () => {
      if (behavior === "hang") return new Promise<DnsAnswer>(() => {}); // Even a resolver ignoring abort cannot retain slots.
      if (behavior === "fail") throw new Error("private-provider-diagnostic");
      return publicAnswer();
    },
  });
  const context = { verifiedOwner: owner };
  const cancellation = new AbortController();
  const first = policy.prepare(input(), cancellation.signal, context);
  cancellation.abort();
  await assert.rejects(first, code("source_cancelled"));
  await assert.rejects(policy.prepare(input(), undefined, context), code("source_timeout"));
  behavior = "fail";
  await assert.rejects(policy.prepare(input(), undefined, context), code("source_dns_failed"));
  behavior = "success";
  await policy.prepare(input(), undefined, context);
});

test("invalid source/owner budgets and unverified context fail before DNS", async () => {
  for (const option of ["maxConcurrent", "maxConcurrentPerSource", "maxConcurrentPerOwner", "timeoutMs"]) {
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => new SourcePolicy({ [option]: value }), /Invalid source validation budget/);
    }
  }
  let calls = 0;
  const policy = new SourcePolicy({ resolve: async () => { calls++; return publicAnswer(); } });
  for (const verifiedOwner of ["not-an-owner", "0x" + "0".repeat(40), "0x1234"]) {
    await assert.rejects(policy.prepare(input(), undefined, { verifiedOwner }), /Invalid verified source owner/);
  }
  assert.equal(calls, 0);
  await policy.prepare(input(), undefined, { verifiedOwner: owner });
});
