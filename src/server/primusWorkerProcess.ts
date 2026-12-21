import { fork, type ChildProcess, type ForkOptions } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isSourcePolicyErrorCode, SourcePolicyError, type PreparedSource } from "./sourcePolicy.js";
import { ProofExecutionError, proofSourceApprovalSchema, proofWorkerMessageSchema, proofWorkerStartSchema,
  type ProofWorkerResult, type ProofWorkerStart, type PublicProofStage } from "./publicProofProtocol.js";

export type PrimusWorkerExecutor = (input: ProofWorkerStart, options?: {
  signal?: AbortSignal; onStage?: (stage: PublicProofStage) => void | Promise<void>;
  approveSource?: () => Promise<PreparedSource>;
}) => Promise<ProofWorkerResult>;

/** Child configuration is server-owned. There is no HTTP field for an executable, environment or worker path. */
export function createPrimusWorkerProcess(options: {
  workerFile?: URL; deadlineMs?: number;
  forkProcess?: (file: URL, options: ForkOptions) => ChildProcess;
} = {}): PrimusWorkerExecutor {
  const deadlineMs = options.deadlineMs ?? 125_000;
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 20 || deadlineMs > 125_000) throw new Error("Invalid proof worker deadline");
  const workerFile = options.workerFile ?? new URL("../../dist/server/publicProofWorker.js", import.meta.url);
  if (workerFile.protocol !== "file:") throw new Error("Use a packaged proof worker file");
  const spawn = options.forkProcess ?? ((file, config) => fork(file, [], config));
  return async (input, execution = {}) => {
    if (execution.signal?.aborted) throw new ProofExecutionError("proof_cancelled");
    const parsed = proofWorkerStartSchema.safeParse(input);
    if (!parsed.success) throw new ProofExecutionError("proof_request_invalid");
    // The child receives only OS support variables; Primus credentials travel through private IPC.
    // Wallet, facilitator, persistence, proxy and NODE_OPTIONS values never enter its environment.
    const environment: NodeJS.ProcessEnv = {};
    for (const name of ["SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG", "TZ"]) {
      if (process.env[name] !== undefined) environment[name] = process.env[name];
    }
    let child: ChildProcess;
    try {
      const settings: ForkOptions & { windowsHide: true } = { stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: environment, windowsHide: true, execArgv: ["--max-old-space-size=256"], serialization: "json",
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
      };
      child = spawn(workerFile, settings);
    } catch { throw new ProofExecutionError("proof_worker_failed"); }
    return new Promise<ProofWorkerResult>((resolve, reject) => {
      let finished = false;
      let outcome: ProofWorkerResult | undefined;
      let failure: Error | undefined;
      let stopping = false;
      let exited = false;
      let progress = Promise.resolve();
      let messages = 0;
      let sourceRequested = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const stages = new Set<string>();
      const timer = setTimeout(() => stop(new ProofExecutionError("proof_timeout")), deadlineMs);
      const abort = () => stop(new ProofExecutionError(execution.signal?.reason instanceof ProofExecutionError &&
        execution.signal.reason.code === "proof_timeout" ? "proof_timeout" : "proof_cancelled"));
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        clearTimeout(killTimer);
        execution.signal?.removeEventListener("abort", abort);
        child.removeAllListeners("message");
        if (failure) reject(failure);
        else if (outcome) resolve(outcome);
        else reject(new ProofExecutionError("proof_worker_failed"));
      };
      function stop(error?: Error) {
        if (finished) return;
        if (stopping) {
          failure ??= error;
          if (exited && failure) finish();
          return;
        }
        stopping = true;
        failure = error;
        // Resolve only after the OS reports exit, so a released job slot cannot hide a live SDK process.
        killTimer = setTimeout(() => { failure ??= new ProofExecutionError("proof_worker_failed"); finish(); }, 2_000);
        try { child.kill("SIGKILL"); } catch { failure ??= new ProofExecutionError("proof_worker_failed"); }
      }
      child.once("exit", () => {
        exited = true;
        clearTimeout(killTimer);
        if (failure || !outcome) { finish(); return; }
        void progress.then(finish, () => { failure ??= new ProofExecutionError("proof_worker_failed"); finish(); });
      });
      child.once("error", () => stop(new ProofExecutionError("proof_worker_failed")));
      child.once("disconnect", () => { if (!stopping) stop(new ProofExecutionError("proof_worker_failed")); });
      child.on("message", (message: unknown) => {
        if (finished || stopping) return;
        try {
          if (++messages > 16 || Buffer.byteLength(JSON.stringify(message), "utf8") > 131_072) throw new Error();
          const checked = proofWorkerMessageSchema.safeParse(message);
          if (!checked.success) throw new Error();
          const event = checked.data;
          if (event.kind === "source_request") {
            if (sourceRequested || !execution.approveSource) throw new Error();
            sourceRequested = true;
            void progress.then(() => execution.approveSource!()).then(source => {
              if (finished || stopping) return;
              const approved = proofSourceApprovalSchema.safeParse({ kind: "source_approved", source });
              if (!approved.success || Buffer.byteLength(JSON.stringify(approved.data), "utf8") > 131_072) {
                stop(new ProofExecutionError("proof_worker_protocol")); return;
              }
              child.send(approved.data, error => { if (error) stop(new ProofExecutionError("proof_worker_failed")); });
            }, error => stop(error instanceof SourcePolicyError || error instanceof ProofExecutionError
              ? error : new ProofExecutionError("proof_worker_failed")));
          } else if (event.kind === "stage") {
            if (!stages.has(event.stage)) {
              stages.add(event.stage);
              progress = progress.then(() => execution.onStage?.(event.stage));
              void progress.catch(() => stop(new ProofExecutionError("proof_worker_failed")));
            }
          } else if (event.kind === "source_failure") {
            if (!isSourcePolicyErrorCode(event.code)) throw new Error();
            stop(new SourcePolicyError(event.code, event.status));
          } else if (event.kind === "failure") stop(new ProofExecutionError(event.code));
          else { outcome = event; stop(); }
        } catch { stop(new ProofExecutionError("proof_worker_protocol")); }
      });
      execution.signal?.addEventListener("abort", abort, { once: true });
      if (execution.signal?.aborted) { abort(); return; }
      try {
        child.send(parsed.data, error => { if (error) stop(new ProofExecutionError("proof_worker_failed")); });
      } catch { stop(new ProofExecutionError("proof_worker_failed")); }
    });
  };
}
