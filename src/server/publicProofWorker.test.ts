import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyRequestSchema } from "../shared/contracts.js";
import { executePublicProofWorker, type PublicPrimusAdapter } from "./publicProofWorker.js";
import { ProofExecutionError, type ProofWorkerStart } from "./publicProofProtocol.js";
import { SourcePolicy, SourcePolicyError, type DnsAnswer } from "./sourcePolicy.js";

const artifact = JSON.parse(readFileSync(new URL("../../docs/evidence/primus-source-policy.json", import.meta.url), "utf8"));
const answer = (): DnsAnswer => ({ addresses: [{ address: "8.8.8.8", family: 4, ttl: 30 }], dnssec: "insecure" });
const request = verifyRequestSchema.parse({ targetUrl: artifact.source, recipient: artifact.proof.recipient,
  claims: [{ name: "title", path: "$.title", operation: "reveal" }, { name: "taskId", path: "$.id", operation: "reveal" }],
});
const policy = () => new SourcePolicy({ resolve: async () => answer() });
const body = '{"title":"delectus aut autem","id":1,"unrelated":"private-response-field"}';
const wire = Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
const code = (value: string) => (error: unknown) => (error instanceof ProofExecutionError || error instanceof SourcePolicyError) && error.code === value;
async function start(): Promise<ProofWorkerStart> {
  return { kind: "start", jobId: "att_" + "a".repeat(32), request,
    requestHash: (await policy().prepare(request)).requestHash,
    credentials: { appId: "public-worker-fixture", appSecret: "0x" + "1".repeat(64) }, sdkTimeoutMs: 90_000, ecdsaCipher: false };
}
function adapter(change: Partial<PublicPrimusAdapter> = {}): PublicPrimusAdapter {
  return { init: async () => true, attest: async (_source, _context, options) => { options.onChunk(wire); return artifact.proof; },
    verify: () => true, close: async () => {}, ...change };
}

test("worker supplies prepared inputs and bound context, exporting no raw response or credentials", async () => {
  const input = await start();
  const stages: string[] = [];
  let closed = false;
  const result = await executePublicProofWorker(input, { sourcePolicy: policy(), onStage: stage => stages.push(stage),
    adapter: async () => adapter({ attest: async (source, context, options) => {
      assert.deepEqual(source.headers, { accept: "application/json", "accept-encoding": "identity" });
      assert.equal(source.url, request.targetUrl);
      assert.deepEqual(context, { attestdnsJob: input.jobId, requestHash: input.requestHash, sourcePolicyVersion: source.policyVersion });
      assert.equal(options.timeoutMs, 90_000);
      options.onChunk(wire.subarray(0, 30)); options.onChunk(wire.subarray(30));
      return artifact.proof;
    }, close: async () => { closed = true; } }),
  });
  assert.deepEqual(stages, ["initializing", "source_validation", "proving"]);
  assert.equal(closed, true);
  assert.equal(result.response.bodyBytes, Buffer.byteLength(body));
  assert.equal(result.sourceValidation.requestHash, input.requestHash);
  const exported = JSON.stringify(result);
  for (const privateValue of ["private-response-field", input.credentials.appId, input.credentials.appSecret]) assert.equal(exported.includes(privateValue), false);
});

test("worker rejects private literals and private-source flows before initializing the SDK", async () => {
  let initialized = 0;
  const options = { sourcePolicy: policy(), adapter: async () => adapter({ init: async () => { initialized++; return true; } }) };
  const input = await start();
  await assert.rejects(executePublicProofWorker({ ...input, request: { ...request, targetUrl: "https://127.0.0.1/private" } }, options), code("source_forbidden_destination"));
  await assert.rejects(executePublicProofWorker({ ...input, request: { ...request, sourceProfileId: "private-source" } }, options), code("proof_source_flow_required"));
  assert.equal(initialized, 0);
});

test("fresh source failure or changed request binding prevents an attestation call", async () => {
  let issued = 0;
  const create = async () => adapter({ attest: async () => { issued++; return artifact.proof; } });
  const input = await start();
  await assert.rejects(executePublicProofWorker(input, { adapter: create,
    sourcePolicy: new SourcePolicy({ resolve: async () => ({ ...answer(), addresses: [{ address: "169.254.169.254", family: 4, ttl: 30 }] }) }),
  }), code("source_forbidden_destination"));
  await assert.rejects(executePublicProofWorker({ ...input, requestHash: "0".repeat(64) }, { sourcePolicy: policy(), adapter: create }), code("proof_request_changed"));
  assert.equal(issued, 0);
});

test("a swallowed SDK stream rejection remains fatal and triggers the worker stop callback", async () => {
  let fatal = "";
  const input = await start();
  await assert.rejects(executePublicProofWorker(input, { sourcePolicy: policy(), onFatal: error => { fatal = error.code; },
    adapter: async () => adapter({ attest: async (_source, _context, options) => {
      try { options.onChunk(Buffer.from("HTTP/1.1 302 Found\r\nLocation: https://private-value.example\r\n\r\n")); } catch { /* Simulate a vendor swallowing progress errors. */ }
      return artifact.proof;
    } }),
  }), code("source_redirect_rejected"));
  assert.equal(fatal, "source_redirect_rejected");
});

test("missing streams, malformed artifacts and failed signatures never return a proof", async () => {
  const input = await start();
  for (const [change, expected] of [
    [{ attest: async () => artifact.proof }, "source_response_invalid"],
    [{ attest: async (_source: unknown, _context: unknown, options: { onChunk: (value: unknown) => void }) => { options.onChunk(wire); return {}; } }, "proof_invalid"],
    [{ verify: () => false }, "proof_signature_invalid"],
  ] as const) await assert.rejects(executePublicProofWorker(input, { sourcePolicy: policy(), adapter: async () => adapter(change) }), code(expected));
});

test("vendor errors are redacted and cleanup failures or stalls do not override the outcome", async () => {
  const input = await start();
  await assert.rejects(executePublicProofWorker(input, { sourcePolicy: policy(), adapter: async () => adapter({
    attest: async () => { throw new Error("private-vendor-diagnostic"); }, close: async () => { throw new Error("private-cleanup"); },
  }) }), error => { assert.ok(code("proof_provider_unavailable")(error)); assert.equal((error as Error).message.includes("private-"), false); return true; });
  const result = await executePublicProofWorker(input, { sourcePolicy: policy(), cleanupMs: 10,
    adapter: async () => adapter({ close: () => new Promise<void>(() => {}) }),
  });
  assert.equal(result.kind, "proof");
});

test("known parser, missing-field, predicate and TLS refusals have stable non-sensitive errors", async () => {
  const input = await start();
  for (const [providerCode, expected] of [["00104", "proof_claim_unsatisfied"], ["30006", "proof_field_missing"],
    ["30003", "proof_source_parse_failed"], ["40002", "proof_source_tls_failed"], ["00002", "proof_timeout"],
    ["-1002003", "proof_quota_exhausted"], ["-1002005", "proof_quota_exhausted"]]) {
    await assert.rejects(executePublicProofWorker(input, { sourcePolicy: policy(), adapter: async () => adapter({
      attest: async () => { throw Object.assign(new Error("private-provider-detail"), { code: providerCode }); },
    }) }), error => { assert.ok(code(expected!)(error)); assert.equal((error as Error).message.includes("private-provider"), false); return true; });
  }
});
