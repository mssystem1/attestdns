import assert from "node:assert/strict";
import { fork, type ForkOptions } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyRequestSchema } from "../shared/contracts.js";
import { createPrimusWorkerProcess } from "./primusWorkerProcess.js";
import { ProofExecutionError, type ProofWorkerStart } from "./publicProofProtocol.js";
import { SourcePolicy, SourcePolicyError } from "./sourcePolicy.js";

const fixture = JSON.parse(readFileSync(new URL("../../docs/evidence/primus-source-policy.json", import.meta.url), "utf8"));
const input: ProofWorkerStart = { kind: "start", jobId: "att_" + "a".repeat(32), requestHash: fixture.sourceValidation.requestHash,
  request: verifyRequestSchema.parse({ targetUrl: fixture.source, recipient: fixture.proof.recipient, parsePath: "$.title" }),
  credentials: { appId: "process-fixture", appSecret: "0x" + "1".repeat(64) }, sdkTimeoutMs: 90_000, ecdsaCipher: false };
const code = (expected: string) => (error: unknown) => (error instanceof ProofExecutionError || error instanceof SourcePolicyError) && error.code === expected;
function fixtureProcess(mode: string, deadlineMs = 5000) {
  let pid: number | undefined;
  let settings: ForkOptions;
  const run = createPrimusWorkerProcess({ workerFile: new URL("../testing/primusWorkerFixture.mjs", import.meta.url), deadlineMs,
    forkProcess: (file, options) => { settings = options; const child = fork(file, [mode], options); pid = child.pid; return child; },
  });
  return { run, settings: () => settings!, stopped() {
    assert.ok(pid);
    assert.throws(() => process.kill(pid!, 0), (error: unknown) => (error as NodeJS.ErrnoException).code === "ESRCH");
  } };
}

test("real child exits before success returns and receives no wallet/facilitator/Node-option environment", async () => {
  const previous = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = "--fixture-invalid-option";
  try {
    const worker = fixtureProcess("success");
    const result = await worker.run(input);
    worker.stopped();
    assert.equal(result.proof.data, fixture.proof.data);
    assert.deepEqual(worker.settings().execArgv, ["--max-old-space-size=256"]);
    assert.deepEqual(worker.settings().stdio, ["ignore", "ignore", "ignore", "ipc"]);
    for (const name of ["NODE_OPTIONS", "TEST_WALLET_PRIVATE_KEY", "CDP_API_KEY_SECRET", "REDIS_URL", "PRIMUS_APP_SECRET_ATTESTDNS"]) {
      assert.equal(Object.hasOwn(worker.settings().env!, name), false);
    }
  } finally { if (previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = previous; }
});

test("actual hanging child is killed on caller cancellation and on its hard deadline", async () => {
  const cancelled = fixtureProcess("hang");
  const controller = new AbortController();
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const pending = cancelled.run(input, { signal: controller.signal, onStage: () => ready() });
  await started;
  controller.abort(new Error("fixture-private-cancellation-reason"));
  await assert.rejects(pending, code("proof_cancelled"));
  cancelled.stopped();
  const timeout = fixtureProcess("hang", 100);
  await assert.rejects(timeout.run(input), code("proof_timeout"));
  timeout.stopped();
});

test("malformed, oversized, unknown-code and flooding IPC messages fail closed without diagnostics", async () => {
  for (const mode of ["malformed", "huge", "unsafe_code", "flood"]) {
    const worker = fixtureProcess(mode);
    await assert.rejects(worker.run(input), error => {
      assert.ok(code("proof_worker_protocol")(error));
      assert.equal((error as Error).message.includes("fixture-private"), false);
      return true;
    });
    worker.stopped();
  }
});

test("source refusals retain their stable code while exit or IPC loss cannot count as success", async () => {
  for (const [mode, expected] of [["source_failure", "source_domain_blocked"], ["early_exit", "proof_worker_failed"], ["disconnect", "proof_worker_failed"]]) {
    const worker = fixtureProcess(mode!);
    await assert.rejects(worker.run(input), code(expected!));
    worker.stopped();
  }
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(createPrimusWorkerProcess()(input, { signal: cancelled.signal }), code("proof_cancelled"));
});

test("asynchronous progress must finish, and a rejected or stalled update cannot produce success", async () => {
  const success = fixtureProcess("success");
  let persisted = false;
  await success.run(input, { onStage: async () => {
    await new Promise(resolve => setTimeout(resolve, 20)); persisted = true;
  } });
  assert.equal(persisted, true);
  success.stopped();
  const failed = fixtureProcess("success");
  await assert.rejects(failed.run(input, { onStage: async () => { throw new Error("fixture-private-storage-error"); } }), code("proof_worker_failed"));
  failed.stopped();
  const stalled = fixtureProcess("success", 1000);
  let progressStarted = false;
  await assert.rejects(stalled.run(input, { onStage: () => { progressStarted = true; return new Promise<void>(() => {}); } }), code("proof_timeout"));
  assert.equal(progressStarted, true);
  stalled.stopped();
});

test("initialized worker requests server-owned source approval, and a refusal stops it", async () => {
  const policy = new SourcePolicy({ resolve: async () => ({
    addresses: [{ address: "8.8.8.8", family: 4, ttl: 30 }], dnssec: "insecure",
  }) });
  let approvals = 0;
  const worker = fixtureProcess("approval");
  const result = await worker.run(input, { approveSource: async () => { approvals++; return policy.prepare(input.request); } });
  worker.stopped();
  assert.equal(approvals, 1);
  assert.equal(result.sourceValidation.requestHash, (await policy.prepare(input.request)).requestHash);
  const refused = fixtureProcess("approval");
  await assert.rejects(refused.run(input, { approveSource: async () => { throw new SourcePolicyError("source_suspended", 503); } }), code("source_suspended"));
  refused.stopped();
});
