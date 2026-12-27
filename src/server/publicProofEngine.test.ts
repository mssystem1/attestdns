import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyRequestSchema } from "../shared/contracts.js";
import { createPublicProofEngine } from "./publicProofEngine.js";
import { ProofExecutionError, type ProofWorkerResult } from "./publicProofProtocol.js";
import { SourcePolicy } from "./sourcePolicy.js";
import { VerifierError } from "./primusVerifier.js";
import type { PrimusWorkerExecutor } from "./primusWorkerProcess.js";
import type { VerifierConfiguration } from "./verifierConfig.js";

const evidence = JSON.parse(readFileSync(new URL("../../docs/evidence/primus-public-service.json", import.meta.url), "utf8"));
const request = () => verifyRequestSchema.parse({ targetUrl: evidence.source, recipient: evidence.proof.recipient,
  claims: [{ name: "title", path: "$.title", operation: "reveal" }, { name: "taskId", path: "$.id", operation: "reveal" }],
});
const configuration: VerifierConfiguration = { network: "base", chainId: 8453, caip2: "eip155:8453",
  address: "0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE", rpcUrls: ["https://rpc.example"] };
const credentials = { appId: "engine-fixture", appSecret: "0x" + "1".repeat(64) };
const execution = () => ({ jobId: evidence.jobId, expectedRequestHash: evidence.requestHash });
const publicAnswer = () => ({ addresses: [{ address: "8.8.8.8", family: 4 as const, ttl: 30 }], dnssec: "insecure" as const });
const result = (): ProofWorkerResult => ({ kind: "proof", proof: structuredClone(evidence.proof), response: { ...evidence.response },
  sourceValidation: structuredClone(evidence.sourceValidation), sdkSignatureValid: true });
const code = (value: string) => (error: unknown) => error instanceof ProofExecutionError && error.code === value;
function harness(options: { change?: (value: ProofWorkerResult) => void; failVerifier?: string; badVerification?: boolean; expired?: boolean } = {}) {
  let clock = evidence.startedAt;
  let workers = 0;
  let verifications = 0;
  const sourcePolicy = new SourcePolicy({ resolve: async () => publicAnswer(), now: () => clock });
  const engine = createPublicProofEngine({ credentials, verifiers: [configuration], sourcePolicy, now: () => clock,
    worker: async (_input, execution) => {
      workers++;
      clock = evidence.sourceValidation.validatedAt;
      const approved = await execution!.approveSource!();
      clock = options.expired ? evidence.proof.timestamp + 180_001 : evidence.completedAt;
      const value = result();
      value.sourceValidation = { policyVersion: approved.policyVersion, requestHash: approved.requestHash,
        dnssec: approved.dnssec as "insecure", validatedAt: approved.validatedAt, destinationExpiresAt: approved.destinationExpiresAt,
        addressFamilies: [...new Set(approved.addresses.map(address => address.family))].sort() };
      options.change?.(value); return value;
    },
    verifyContract: async (_config, proof, signal) => {
      verifications++;
      assert.equal(signal.aborted, false);
      assert.equal(proof.data, evidence.proof.data);
      if (options.failVerifier) throw new VerifierError(options.failVerifier as "verifier_rpc_unavailable" | "verifier_proof_rejected");
      return { ...evidence.verification, ...(options.badVerification ? { network: "eip155:1" } : {}) };
    },
  });
  return { engine, counts: () => ({ workers, verifications }) };
}

test("service independently verifies the real signed worker proof and returns an immutable checked result", async () => {
  const fixture = harness();
  const stages: string[] = [];
  const value = await fixture.engine.execute(request(), { ...execution(), onStage: async stage => { stages.push(stage); } });
  assert.deepEqual(value.claims, evidence.claims);
  assert.deepEqual(value.verification, evidence.verification);
  assert.deepEqual(fixture.counts(), { workers: 1, verifications: 1 });
  assert.deepEqual(stages, ["source_validation", "verifying"]);
  assert.equal(Object.isFrozen(value.proof.request), true);
  assert.equal(Object.isFrozen(value.proof.signatures), true);
  assert.throws(() => { value.proof.data = "changed"; }, TypeError);
});

test("changed quote binding, unsupported flows, bad input and an unqualified verifier never start a worker", async () => {
  const fixture = harness();
  await assert.rejects(fixture.engine.execute(request(), { ...execution(), expectedRequestHash: "0".repeat(64) }), code("proof_request_changed"));
  await assert.rejects(fixture.engine.execute(request(), { ...execution(), jobId: "private-job" }), code("proof_request_invalid"));
  await assert.rejects(fixture.engine.execute({ ...request(), sourceProfileId: "private-source" }, execution()), code("proof_source_flow_required"));
  await assert.rejects(fixture.engine.execute({ ...request(), verifierNetwork: "eip155:42161" }, execution()), code("proof_verifier_unavailable"));
  assert.deepEqual(fixture.counts(), { workers: 0, verifications: 0 });
});

test("parent rejects a worker's false signature claim, unrelated disclosures and another job context before RPC", async () => {
  const badSignature = harness({ change: value => { value.proof.data = JSON.stringify({ title: "modified-title", taskId: "1" }); } });
  await assert.rejects(badSignature.engine.execute(request(), execution()), code("proof_signature_invalid"));
  assert.equal(badSignature.counts().verifications, 0);
  for (const change of [
    (value: ProofWorkerResult) => { value.proof.data = JSON.stringify({ title: "delectus aut autem", taskId: "1", privateField: "unrelated" }); },
    (value: ProofWorkerResult) => { value.proof.request.header = '{"Authorization":"private-value"}'; },
    (value: ProofWorkerResult) => { value.proof.recipient = "0x" + "2".repeat(40); },
    (value: ProofWorkerResult) => { value.proof.request.url = "https://other.example/private"; },
    (value: ProofWorkerResult) => { value.proof.request.body = "private-source-body"; },
    (value: ProofWorkerResult) => { value.proof.additionParams = JSON.stringify({ ...JSON.parse(value.proof.additionParams), attestdnsJob: "att_" + "0".repeat(32) }); },
  ]) {
    const fixture = harness({ change });
    await assert.rejects(fixture.engine.execute(request(), execution()), code("proof_invalid"));
    assert.equal(fixture.counts().verifications, 0);
  }
});

test("stale validation and expired signed proofs cannot become new receipts", async () => {
  const stale = harness({ change: value => {
    value.sourceValidation.validatedAt = evidence.startedAt - 1;
    value.sourceValidation.destinationExpiresAt = evidence.startedAt + 10_000;
  } });
  await assert.rejects(stale.engine.execute(request(), execution()), code("proof_request_changed"));
  const expired = harness({ expired: true });
  await assert.rejects(expired.engine.execute(request(), execution()), code("proof_invalid"));
  assert.equal(stale.counts().verifications + expired.counts().verifications, 0);
});

test("independent RPC failure, actual verifier rejection and wrong verifier metadata remain distinct", async () => {
  for (const [failure, expected] of [["verifier_rpc_unavailable", "proof_verifier_unavailable"], ["verifier_proof_rejected", "proof_verification_failed"]]) {
    const fixture = harness({ failVerifier: failure });
    await assert.rejects(fixture.engine.execute(request(), execution()), code(expected!));
  }
  const wrong = harness({ badVerification: true });
  await assert.rejects(wrong.engine.execute(request(), execution()), code("proof_verification_failed"));
});

test("caller mutation cannot change the source or execution context after dispatch", async () => {
  const fixture = harness();
  const input = request();
  const context = execution();
  const pending = fixture.engine.execute(input, context);
  input.targetUrl = "https://other.example/private";
  context.jobId = "att_" + "0".repeat(32);
  context.expectedRequestHash = "0".repeat(64);
  const value = await pending;
  assert.equal(value.jobId, evidence.jobId);
  assert.equal(value.proof.request.url, evidence.source);
});

test("execution limits cover verified owners and sources through the whole worker lifetime and release on cancellation", async () => {
  const sourcePolicy = new SourcePolicy({ resolve: async () => publicAnswer() });
  const primary = request();
  const secondary = { ...request(), targetUrl: "https://other.example/record", recipient: "0x" + "2".repeat(40) };
  const hash = (await sourcePolicy.prepare(primary)).requestHash;
  const secondHash = (await sourcePolicy.prepare(secondary)).requestHash;
  let started!: () => void;
  let ready = new Promise<void>(resolve => { started = resolve; });
  let fail = false;
  const worker: PrimusWorkerExecutor = async (_input, options) => {
    if (fail) throw new ProofExecutionError("proof_provider_unavailable");
    started();
    return new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(options.signal!.reason), { once: true }));
  };
  const engine = createPublicProofEngine({ credentials, verifiers: [configuration], sourcePolicy, worker, maxConcurrent: 2 });
  const owner = "0x" + "ab".repeat(20);
  const firstCancellation = new AbortController();
  const first = engine.execute(primary, { ...execution(), expectedRequestHash: hash, verifiedOwner: owner, signal: firstCancellation.signal });
  await ready;
  await assert.rejects(engine.execute(primary, { ...execution(), expectedRequestHash: hash }), code("proof_busy"));
  await assert.rejects(engine.execute(secondary, { ...execution(), expectedRequestHash: secondHash, verifiedOwner: "0x" + "AB".repeat(20) }), code("proof_busy"));
  const secondCancellation = new AbortController();
  ready = new Promise<void>(resolve => { started = resolve; });
  const second = engine.execute(secondary, { ...execution(), expectedRequestHash: secondHash, signal: secondCancellation.signal });
  await ready;
  const third = { ...request(), targetUrl: "https://third.example/record" };
  const thirdHash = (await sourcePolicy.prepare(third)).requestHash;
  await assert.rejects(engine.execute(third, { ...execution(), expectedRequestHash: thirdHash }), code("proof_busy"));
  firstCancellation.abort(new Error("private-client-reason"));
  await assert.rejects(first, code("proof_cancelled"));
  secondCancellation.abort();
  await assert.rejects(second, code("proof_cancelled"));
  fail = true;
  await assert.rejects(engine.execute(primary, { ...execution(), expectedRequestHash: hash, verifiedOwner: owner }), code("proof_provider_unavailable"));
});

test("paid proofs wait for a busy source, resume on release, and can cancel while waiting", async () => {
  const sourcePolicy = new SourcePolicy({ resolve: async () => publicAnswer() });
  const input = request();
  const expectedRequestHash = (await sourcePolicy.prepare(input)).requestHash;
  const context = { ...execution(), expectedRequestHash, waitForCapacity: true };
  const activeCancellation = new AbortController();
  const waitingCancellation = new AbortController();
  let workerCalls = 0;
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const engine = createPublicProofEngine({ credentials, verifiers: [configuration], sourcePolicy,
    worker: async (_input, execution) => {
      if (++workerCalls > 1) throw new ProofExecutionError("proof_provider_unavailable");
      started();
      await new Promise<void>((_resolve, reject) => execution!.signal!.addEventListener("abort",
        () => reject(execution!.signal!.reason), { once: true }));
      return result();
    },
  });
  const active = assert.rejects(engine.execute(input, { ...context, signal: activeCancellation.signal }), code("proof_cancelled"));
  await ready;

  let markCancelledWaiting!: () => void;
  const cancelledWaiting = new Promise<void>(resolve => { markCancelledWaiting = resolve; });
  const cancelled = assert.rejects(engine.execute(input, { ...context, signal: waitingCancellation.signal, onStage: stage => {
    if (stage === "waiting_for_capacity") markCancelledWaiting();
  } }), code("proof_cancelled"));
  await cancelledWaiting;
  waitingCancellation.abort();
  await cancelled;
  assert.equal(workerCalls, 1);

  let markWaiting!: () => void;
  const waiting = new Promise<void>(resolve => { markWaiting = resolve; });
  const next = assert.rejects(engine.execute(input, { ...context, onStage: stage => {
    if (stage === "waiting_for_capacity") markWaiting();
  } }), code("proof_provider_unavailable"));
  await waiting;
  assert.equal(workerCalls, 1);
  activeCancellation.abort();
  await Promise.all([active, next]);
  assert.equal(workerCalls, 2);
});

test("overall deadline and failed asynchronous progress stop work without disclosing exceptions", async () => {
  let workers = 0;
  const hangingPolicy = new SourcePolicy({ resolve: async () => new Promise(() => {}) });
  const engine = createPublicProofEngine({ credentials, verifiers: [configuration], sourcePolicy: hangingPolicy, timeoutMs: 20,
    worker: async () => { workers++; return result(); },
  });
  await assert.rejects(engine.execute(request(), execution()), code("proof_timeout"));
  assert.equal(workers, 0);
  const fixture = harness();
  await assert.rejects(fixture.engine.execute(request(), { ...execution(), onStage: async () => { throw new Error("private-storage-diagnostic"); } }), error => {
    assert.ok(code("proof_worker_failed")(error));
    assert.equal((error as Error).message.includes("private-storage"), false);
    return true;
  });
  assert.deepEqual(fixture.counts(), { workers: 0, verifications: 0 });
});
