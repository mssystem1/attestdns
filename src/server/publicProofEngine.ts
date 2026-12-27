import { setTimeout as wait } from "node:timers/promises";
import { verifyRequestSchema, walletAddressSchema, type VerifyRequest } from "../shared/contracts.js";
import { readPrimusCredentials, type PrimusCredentials } from "./config.js";
import { checkAttestationPolicy, ProofPolicyError, verifySdkSignature } from "./proofPolicy.js";
import { verifyThroughPrimusContract, VerifierError, type PrimusAttestation } from "./primusVerifier.js";
import { createPrimusWorkerProcess, type PrimusWorkerExecutor } from "./primusWorkerProcess.js";
import { ProofExecutionError, proofJobIdSchema, proofRequestHashSchema, proofWorkerResultSchema,
  publicProofContext, requireHeadlessPublicSource, type PublicProofStage } from "./publicProofProtocol.js";
import { canonicalSourceUrl, SourcePolicy, SourcePolicyError, type PreparedSource } from "./sourcePolicy.js";
import type { VerifierConfiguration } from "./verifierConfig.js";

export type IndependentProofVerification = Awaited<ReturnType<typeof verifyThroughPrimusContract>>;
export interface PublicProofExecution {
  jobId: string;
  expectedRequestHash: string;
  /** Trusted server identity, independent of the untrusted receipt recipient. */
  verifiedOwner?: string;
  waitForCapacity?: boolean;
  signal?: AbortSignal;
  onStage?: (stage: PublicProofStage, signal: AbortSignal) => void | Promise<void>;
}

function immutable<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}

async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void operation.catch(() => undefined); throw signal.reason; }
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    })]);
  } finally { if (abort) signal.removeEventListener("abort", abort); }
}

const capacityPollMs = 250;

export async function prepareProofSource(policy: SourcePolicy, request: VerifyRequest, signal: AbortSignal,
  owner: string | undefined, onWaiting: () => void | Promise<void>) {
  let notified = false;
  while (true) {
    signal.throwIfAborted();
    try { return await policy.prepare(request, signal, { verifiedOwner: owner }); }
    catch (error) {
      if (!(error instanceof SourcePolicyError) || error.code !== "source_busy") throw error;
    }
    if (!notified) { await onWaiting(); notified = true; }
    await wait(capacityPollMs, undefined, { signal });
  }
}

/** Reusable server service. Payment/job orchestration must claim a job before calling execute. */
export function createPublicProofEngine(options: {
  credentials: PrimusCredentials;
  verifiers: readonly VerifierConfiguration[];
  sourcePolicy?: SourcePolicy;
  worker?: PrimusWorkerExecutor;
  verifyContract?: (configuration: VerifierConfiguration, proof: PrimusAttestation, signal: AbortSignal) => Promise<IndependentProofVerification>;
  now?: () => number;
  timeoutMs?: number;
  maxConcurrent?: number;
  maxConcurrentPerSource?: number;
  maxConcurrentPerOwner?: number;
  ecdsaCipher?: boolean;
}) {
  const read = readPrimusCredentials({ PRIMUS_APP_ID_ATTESTDNS: options.credentials.appId,
    PRIMUS_APP_SECRET_ATTESTDNS: options.credentials.appSecret });
  if (!read) throw new ProofExecutionError("proof_provider_unavailable");
  const credentials = Object.freeze({ ...read });
  const verifiers = options.verifiers.map(config => Object.freeze({ ...config, rpcUrls: Object.freeze([...config.rpcUrls]) }));
  const sourcePolicy = options.sourcePolicy ?? new SourcePolicy();
  const worker = options.worker ?? createPrimusWorkerProcess();
  const verifyContract = options.verifyContract ?? ((config, proof, signal) => verifyThroughPrimusContract(config, proof, signal));
  const now = options.now ?? Date.now;
  const ecdsaCipher = options.ecdsaCipher ?? false;
  const limits = { timeoutMs: options.timeoutMs ?? 180_000, global: options.maxConcurrent ?? 2,
    source: options.maxConcurrentPerSource ?? 1, owner: options.maxConcurrentPerOwner ?? 1 };
  if (Object.values(limits).some(value => !Number.isSafeInteger(value) || value < 1) || limits.timeoutMs > 180_000) {
    throw new Error("Invalid proof execution limits");
  }
  let active = 0;
  const activeSources = new Map<string, number>();
  const activeOwners = new Map<string, number>();
  const tryAcquire = (source: string, owner?: string) => {
    const sourceCount = activeSources.get(source) ?? 0;
    const ownerCount = owner ? activeOwners.get(owner) ?? 0 : 0;
    if (active >= limits.global || sourceCount >= limits.source || (owner && ownerCount >= limits.owner)) {
      return;
    }
    active++;
    activeSources.set(source, sourceCount + 1);
    if (owner) activeOwners.set(owner, ownerCount + 1);
    return () => {
      active--;
      for (const [map, key] of [[activeSources, source], [activeOwners, owner]] as const) {
        if (!key) continue;
        const count = map.get(key)!;
        if (count === 1) map.delete(key); else map.set(key, count - 1);
      }
    };
  };

  return {
    async execute(input: VerifyRequest, execution: PublicProofExecution) {
      execution = Object.freeze({ ...execution });
      if (execution.signal?.aborted) throw new ProofExecutionError("proof_cancelled");
      const parsed = verifyRequestSchema.safeParse(input);
      if (!parsed.success || !proofJobIdSchema.safeParse(execution.jobId).success ||
        !proofRequestHashSchema.safeParse(execution.expectedRequestHash).success ||
        (execution.verifiedOwner !== undefined && !walletAddressSchema.safeParse(execution.verifiedOwner).success)) {
        throw new ProofExecutionError("proof_request_invalid");
      }
      const request = immutable(parsed.data);
      requireHeadlessPublicSource(request);
      const origin = canonicalSourceUrl(request.targetUrl!).origin;
      const verifier = verifiers.find(config => config.network === "base" && config.chainId === 8453 && config.caip2 === "eip155:8453" &&
        (!request.verifierNetwork || request.verifierNetwork === config.caip2));
      if (!verifier) throw new ProofExecutionError("proof_verifier_unavailable");
      const owner = execution.verifiedOwner?.toLowerCase();
      const controller = new AbortController();
      const cancel = () => controller.abort(new ProofExecutionError("proof_cancelled"));
      execution.signal?.addEventListener("abort", cancel, { once: true });
      const timer = setTimeout(() => controller.abort(new ProofExecutionError("proof_timeout")), limits.timeoutMs);
      let release: (() => void) | undefined;
      const emit = async (stage: PublicProofStage) => {
        controller.signal.throwIfAborted();
        await abortable(Promise.resolve().then(() => execution.onStage?.(stage, controller.signal)), controller.signal);
      };
      const prepare = () => execution.waitForCapacity
        ? prepareProofSource(sourcePolicy, request, controller.signal, owner, () => emit("waiting_for_capacity"))
        : sourcePolicy.prepare(request, controller.signal, { verifiedOwner: owner });
      try {
        if (execution.signal?.aborted) cancel();
        controller.signal.throwIfAborted();
        release = tryAcquire(origin, owner);
        if (!release) {
          if (!execution.waitForCapacity) throw new ProofExecutionError("proof_busy");
          await emit("waiting_for_capacity");
          while (!(release = tryAcquire(origin, owner))) {
            await wait(capacityPollMs, undefined, { signal: controller.signal });
          }
        }
        const startedAt = now();
        await emit("source_validation");
        const source = await prepare();
        if (source.requestHash !== execution.expectedRequestHash) throw new ProofExecutionError("proof_request_changed");
        if (source.destinationExpiresAt <= now()) throw new SourcePolicyError("source_dns_failed", 502);
        let approvedSource: PreparedSource | undefined;
        const result = proofWorkerResultSchema.safeParse(await worker({ kind: "start", credentials,
          jobId: execution.jobId, requestHash: source.requestHash, request,
          sdkTimeoutMs: 90_000, ecdsaCipher,
        }, { signal: controller.signal, onStage: emit, approveSource: async () => {
          const fresh = await prepare();
          if (fresh.requestHash !== execution.expectedRequestHash) throw new ProofExecutionError("proof_request_changed");
          if (fresh.destinationExpiresAt <= now()) throw new SourcePolicyError("source_dns_failed", 502);
          approvedSource = fresh;
          if (execution.waitForCapacity) await emit("source_validation");
          return fresh;
        } }));
        if (!result.success) throw new ProofExecutionError("proof_worker_protocol");
        controller.signal.throwIfAborted();
        const { proof, response, sourceValidation } = result.data;
        if (!approvedSource) throw new ProofExecutionError("proof_worker_protocol");
        if (sourceValidation.requestHash !== source.requestHash || sourceValidation.validatedAt !== approvedSource.validatedAt ||
          sourceValidation.destinationExpiresAt !== approvedSource.destinationExpiresAt || sourceValidation.dnssec !== approvedSource.dnssec ||
          sourceValidation.validatedAt < startedAt || sourceValidation.validatedAt > now()) {
          throw new ProofExecutionError("proof_request_changed");
        }
        await emit("verifying");
        // Review disclosure before sending any proof fields to the independent RPC.
        const checked = checkAttestationPolicy(proof, { sourceUrl: source.url, method: source.method,
          recipient: source.recipient, claims: source.claims, context: publicProofContext(execution.jobId, source),
          algorithmType: "proxytls", notBeforeMs: startedAt, maxAgeMs: limits.timeoutMs,
          signedHeader: "", signedBody: "",
        }, now());
        if (!await abortable(verifySdkSignature(checked.proof), controller.signal)) throw new ProofExecutionError("proof_signature_invalid");
        const verification = await abortable(verifyContract(verifier, checked.proof, controller.signal), controller.signal);
        if (!verification || verification.valid !== true || verification.network !== verifier.caip2 ||
          verification.verifier.toLowerCase() !== verifier.address.toLowerCase() || !/^(?:0|[1-9]\d{0,29})$/.test(verification.blockNumber)) {
          throw new ProofExecutionError("proof_verification_failed");
        }
        controller.signal.throwIfAborted();
        return immutable({ jobId: execution.jobId, requestHash: source.requestHash,
          proof: checked.proof, claims: checked.claims, verification, response, sourceValidation,
          sdkSignatureValid: true as const, startedAt, completedAt: now() });
      } catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason;
        if (error instanceof SourcePolicyError || error instanceof ProofExecutionError) throw error;
        if (error instanceof ProofPolicyError) throw new ProofExecutionError("proof_invalid");
        if (error instanceof VerifierError) throw new ProofExecutionError(error.code === "verifier_proof_rejected"
          ? "proof_verification_failed" : "proof_verifier_unavailable");
        throw new ProofExecutionError("proof_worker_failed");
      } finally {
        clearTimeout(timer);
        execution.signal?.removeEventListener("abort", cancel);
        if (!controller.signal.aborted) controller.abort(new ProofExecutionError("proof_cancelled"));
        release?.();
      }
    },
  };
}

export type PublicProofEngine = ReturnType<typeof createPublicProofEngine>;
export type VerifiedPublicProof = Awaited<ReturnType<PublicProofEngine["execute"]>>;
