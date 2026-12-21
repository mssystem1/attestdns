import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PrimusCredentials } from "./config.js";
import { HttpResponseGuard, sdkResponseChunk } from "./httpResponseGuard.js";
import { attestationSchema, type PrimusAttestation } from "./primusVerifier.js";
import { canonicalSourceUrl, SourcePolicy, SourcePolicyError, type PreparedSource } from "./sourcePolicy.js";
import { ProofExecutionError, proofWorkerStartSchema, publicProofContext, requirePublicReveal,
  type ProofWorkerResult, type ProofWorkerStart, type PublicProofStage } from "./publicProofProtocol.js";

export interface PublicPrimusAdapter {
  init(credentials: PrimusCredentials): Promise<boolean>;
  attest(source: PreparedSource, context: Readonly<Record<string, string>>, options: {
    timeoutMs: number; ecdsaCipher: boolean; onChunk: (data: unknown) => void;
  }): Promise<unknown>;
  verify(proof: PrimusAttestation): boolean;
  close(): Promise<void>;
}

async function createPrimusAdapter(): Promise<PublicPrimusAdapter> {
  const { PrimusCoreTLS } = await import("@primuslabs/zktls-core-sdk");
  const sdk = new PrimusCoreTLS();
  return {
    init: async credentials => await sdk.init(credentials.appId, credentials.appSecret,
      { backend: "wasm", concurrency: 1, logLevel: "error" }) !== false,
    attest: async (source, context, options) => {
      const request = sdk.generateRequestParams({ url: source.url, method: source.method,
        header: { ...source.headers }, body: source.body }, source.claims.map(claim => ({
        keyName: claim.name, parseType: "json", parsePath: claim.path,
      })), source.recipient);
      request.setAttMode({ algorithmType: "proxytls" });
      request.setAdditionParams(JSON.stringify(context));
      if (options.ecdsaCipher) request.setSslCipher("ECDHE-ECDSA-AES128-GCM-SHA256");
      return sdk.startAttestation(request, {
        timeout: options.timeoutMs, offlineTimeout: Math.min(options.timeoutMs, 60_000),
        stream: true, abortOnProgressError: true, proveLargeData: false,
        onProgress: (event: { type: string; data?: unknown }) => {
          if (event.type === "stream-data") options.onChunk(event.data);
        },
      });
    },
    verify: proof => sdk.verifyAttestation(proof), close: () => sdk.close(),
  };
}

/** Only the child entry uses real credentials. Dependencies here support controlled SDK/stream fixtures. */
export async function executePublicProofWorker(input: ProofWorkerStart, options: {
  adapter?: () => Promise<PublicPrimusAdapter>; sourcePolicy?: SourcePolicy;
  onStage?: (stage: PublicProofStage) => void; onFatal?: (error: SourcePolicyError) => void;
  now?: () => number; cleanupMs?: number;
} = {}): Promise<ProofWorkerResult> {
  const payload = proofWorkerStartSchema.safeParse(input);
  if (!payload.success) throw new ProofExecutionError("proof_request_invalid");
  const start = payload.data;
  requirePublicReveal(start.request);
  canonicalSourceUrl(start.request.targetUrl!);
  const now = options.now ?? Date.now;
  let sdk: PublicPrimusAdapter | undefined;
  let responseFailure: SourcePolicyError | undefined;
  const guard = new HttpResponseGuard();
  try {
    options.onStage?.("initializing");
    sdk = await (options.adapter ?? createPrimusAdapter)();
    if (!await sdk.init(start.credentials)) throw new ProofExecutionError("proof_provider_unavailable");
    options.onStage?.("source_validation");
    const source = await (options.sourcePolicy ?? new SourcePolicy()).prepare(start.request);
    if (source.requestHash !== start.requestHash) throw new ProofExecutionError("proof_request_changed");
    if (source.destinationExpiresAt <= now()) throw new SourcePolicyError("source_dns_failed", 502);
    options.onStage?.("proving");
    const issued = await sdk.attest(source, publicProofContext(start.jobId, source), {
      timeoutMs: start.sdkTimeoutMs, ecdsaCipher: start.ecdsaCipher,
      onChunk(data) {
        try { guard.push(sdkResponseChunk(data)); }
        catch (error) {
          responseFailure = error instanceof SourcePolicyError ? error : new SourcePolicyError("source_response_invalid", 502);
          options.onFatal?.(responseFailure);
          throw responseFailure;
        }
      },
    });
    if (responseFailure) throw responseFailure;
    const response = guard.finish();
    const parsed = attestationSchema.safeParse(issued);
    if (!parsed.success) throw new ProofExecutionError("proof_invalid");
    if (!sdk.verify(parsed.data)) throw new ProofExecutionError("proof_signature_invalid");
    return { kind: "proof", proof: parsed.data, response: { ...response }, sdkSignatureValid: true,
      sourceValidation: { policyVersion: source.policyVersion, requestHash: source.requestHash, dnssec: source.dnssec as "secure" | "insecure" | "unavailable",
        validatedAt: source.validatedAt, destinationExpiresAt: source.destinationExpiresAt,
        addressFamilies: [...new Set(source.addresses.map(address => address.family))].sort(),
      },
    };
  } catch (error) {
    if (error instanceof ProofExecutionError || error instanceof SourcePolicyError) throw error;
    if (error && typeof error === "object" && "code" in error && error.code === "00104") {
      throw new ProofExecutionError("proof_claim_unsatisfied");
    }
    throw new ProofExecutionError("proof_provider_unavailable");
  } finally {
    if (sdk) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([Promise.resolve().then(() => sdk!.close()).catch(() => undefined), new Promise<void>(resolve => {
        timer = setTimeout(resolve, options.cleanupMs ?? 1_000);
      })]); } finally { clearTimeout(timer); }
    }
  }
}

function sendAndExit(message: unknown, code: number): void {
  try { process.send?.(message as object, () => process.exit(code)); } catch { process.exit(code); }
  setTimeout(() => process.exit(code), 100);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (!process.send) process.exit(1);
  process.once("message", (input: unknown) => {
    const parsed = proofWorkerStartSchema.safeParse(input);
    if (!parsed.success) { sendAndExit({ kind: "failure", code: "proof_request_invalid" }, 1); return; }
    const failure = (error: unknown) => sendAndExit(error instanceof SourcePolicyError
      ? { kind: "source_failure", code: error.code, status: error.status }
      : { kind: "failure", code: error instanceof ProofExecutionError ? error.code : "proof_worker_failed" }, 1);
    void executePublicProofWorker(parsed.data, {
      onStage: stage => process.send?.({ kind: "stage", stage }), onFatal: failure,
    }).then(result => sendAndExit(result, 0), failure);
  });
}
