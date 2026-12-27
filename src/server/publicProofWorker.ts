import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PrimusCredentials } from "./config.js";
import { requestedClaims } from "../shared/contracts.js";
import { domainProofQuery, readDnsProofResponse } from "../shared/domainProof.js";
import { HttpResponseGuard, sdkResponseChunk } from "./httpResponseGuard.js";
import { attestationSchema, type PrimusAttestation } from "./primusVerifier.js";
import { canonicalSourceUrl, SourcePolicy, SourcePolicyError, type PreparedSource } from "./sourcePolicy.js";
import { validateSelectedClaimTypes } from "./selectedClaimTypes.js";
import { ProofExecutionError, proofSourceApprovalSchema, proofWorkerStartSchema, publicProofContext, requireHeadlessPublicSource,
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
      const conditions = source.claims.filter(claim => claim.operation !== "reveal").map(claim => ({
        field: claim.name, op: claim.operation === "equals" ? "STREQ" : ">=", value: claim.value!,
      }));
      if (conditions.length) request.setAttConditions([conditions]);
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
  approveSource?: () => Promise<PreparedSource>;
  onStage?: (stage: PublicProofStage) => void; onFatal?: (error: SourcePolicyError) => void;
  now?: () => number; cleanupMs?: number;
} = {}): Promise<ProofWorkerResult> {
  const payload = proofWorkerStartSchema.safeParse(input);
  if (!payload.success) throw new ProofExecutionError("proof_request_invalid");
  const start = payload.data;
  requireHeadlessPublicSource(start.request);
  canonicalSourceUrl(start.request.targetUrl!);
  const now = options.now ?? Date.now;
  let sdk: PublicPrimusAdapter | undefined;
  let responseFailure: SourcePolicyError | undefined;
  const claims = requestedClaims(start.request);
  const dnsQuery = domainProofQuery(start.request.targetUrl!, claims);
  const guard = new HttpResponseGuard({}, Boolean(dnsQuery));
  const validate = (body: unknown) => {
    if (!dnsQuery) return validateSelectedClaimTypes(body, claims);
    try { readDnsProofResponse(body, dnsQuery); }
    catch { throw new ProofExecutionError("proof_source_parse_failed"); }
  };
  try {
    options.onStage?.("initializing");
    sdk = await (options.adapter ?? createPrimusAdapter)();
    if (!await sdk.init(start.credentials)) throw new ProofExecutionError("proof_provider_unavailable");
    options.onStage?.("source_validation");
    const source = options.approveSource ? await options.approveSource()
      : await (options.sourcePolicy ?? new SourcePolicy()).prepare(start.request);
    if (source.requestHash !== start.requestHash || source.url !== canonicalSourceUrl(start.request.targetUrl!).href ||
      source.method !== "GET" || source.body !== "" || source.recipient.toLowerCase() !== start.request.recipient.toLowerCase() ||
      JSON.stringify(source.claims) !== JSON.stringify(requestedClaims(start.request))) throw new ProofExecutionError("proof_request_changed");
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
    const response = guard.finish(validate);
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
    try { guard.finish(validate); }
    catch (validation) {
      if (validation instanceof ProofExecutionError && ["proof_field_missing", "proof_source_parse_failed"].includes(validation.code)) throw validation;
    }
    if (error && typeof error === "object" && "code" in error) {
      const codes = { "00002": "proof_timeout", "00004": "proof_cancelled", "00104": "proof_claim_unsatisfied",
        "-1002003": "proof_quota_exhausted", "-1002005": "proof_quota_exhausted",
        "30003": "proof_source_parse_failed", "30004": "proof_source_parse_failed", "30005": "proof_source_parse_failed",
        "30006": "proof_field_missing", "40002": "proof_source_tls_failed" } as const;
      if (typeof error.code === "string" && Object.hasOwn(codes, error.code)) {
        throw new ProofExecutionError(codes[error.code as keyof typeof codes]);
      }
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
      approveSource: () => new Promise((resolve, reject) => {
        process.once("message", (message: unknown) => {
          const approval = proofSourceApprovalSchema.safeParse(message);
          if (!approval.success) reject(new ProofExecutionError("proof_worker_protocol"));
          else resolve(approval.data.source);
        });
        process.send?.({ kind: "source_request" });
      }),
    }).then(result => sendAndExit(result, 0), failure);
  });
}
