import { z } from "zod";
import { claimSchema, tlsVerificationFailureMessage, verifyRequestSchema, walletAddressSchema } from "../shared/contracts.js";
import { attestationSchema } from "./primusVerifier.js";
import { defaultHttpResponseLimits } from "./httpResponseGuard.js";
import { isPublicDestination, isSourcePolicyErrorCode, sourcePolicyVersion, type PreparedSource } from "./sourcePolicy.js";

export const proofExecutionErrors = {
  proof_request_invalid: ["Review the public source and requested claims.", 400, false],
  proof_source_flow_required: ["This source or operation requires its registered attestation flow.", 422, false],
  proof_request_changed: ["The source request no longer matches the reviewed terms. Request a new quote.", 409, false],
  proof_busy: ["Attestation capacity is busy. Try again shortly.", 429, true],
  proof_quota_exhausted: ["Primus proof quota is exhausted. Your payment was not settled.", 503, false],
  proof_cancelled: ["Attestation was cancelled.", 499, false],
  proof_timeout: ["The attestation deadline was exceeded.", 504, true],
  proof_provider_unavailable: ["The attestation provider is unavailable. Try again later.", 503, true],
  proof_claim_unsatisfied: ["The source did not satisfy the requested claim.", 422, false],
  proof_field_missing: ["A requested field is absent from the source response.", 422, false],
  proof_source_parse_failed: ["The source value could not be parsed for the requested claim.", 422, false],
  proof_source_tls_failed: [tlsVerificationFailureMessage, 502, false],
  proof_invalid: ["The attestation did not pass receipt policy checks.", 502, false],
  proof_signature_invalid: ["The original attestation signature could not be verified.", 502, false],
  proof_worker_failed: ["The attestation worker could not finish safely.", 502, true],
  proof_worker_protocol: ["The attestation worker returned an unsupported result.", 502, false],
  proof_verifier_unavailable: ["The configured proof verifier is unavailable.", 503, true],
  proof_verification_failed: ["The independent verifier rejected the attestation.", 502, false],
} as const;
export type ProofExecutionCode = keyof typeof proofExecutionErrors;
export class ProofExecutionError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  constructor(readonly code: ProofExecutionCode) {
    const [message, status, retryable] = proofExecutionErrors[code];
    super(message);
    this.name = "ProofExecutionError";
    this.status = status;
    this.retryable = retryable;
  }
}

export const proofJobIdSchema = z.string().regex(/^att_[a-f0-9]{32}$/);
export const proofRequestHashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const proofWorkerStageSchema = z.enum(["initializing", "source_validation", "proving"]);
export type PublicProofStage = z.infer<typeof proofWorkerStageSchema> | "verifying" | "waiting_for_capacity";
const millis = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const sourceValidationSchema = z.object({
  policyVersion: z.literal(sourcePolicyVersion), requestHash: proofRequestHashSchema,
  dnssec: z.enum(["secure", "insecure", "unavailable"]), validatedAt: millis, destinationExpiresAt: millis,
  addressFamilies: z.array(z.union([z.literal(4), z.literal(6)])).min(1).max(2),
}).strict().refine(value => value.destinationExpiresAt > value.validatedAt &&
  value.destinationExpiresAt - value.validatedAt <= 30_000 && new Set(value.addressFamilies).size === value.addressFamilies.length);
export const checkedResponseSchema = z.object({
  status: z.literal(200), contentType: z.string().max(128).regex(/^application\/(?:json|dns-json|[a-z0-9!#$&^_.+-]+\+json)$/),
  wireBytes: z.number().int().positive().max(defaultHttpResponseLimits.maxWireBytes),
  bodyBytes: z.number().int().positive().max(defaultHttpResponseLimits.maxBodyBytes),
}).strict();
export const proofWorkerStartSchema = z.object({
  kind: z.literal("start"), jobId: proofJobIdSchema, requestHash: proofRequestHashSchema,
  request: verifyRequestSchema,
  credentials: z.object({
    appId: z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/),
    appSecret: z.string().regex(/^0x[a-fA-F0-9]{64}$/).refine(value => !/^0x0{64}$/.test(value)),
  }).strict(),
  sdkTimeoutMs: z.number().int().min(1000).max(90_000).default(90_000),
  ecdsaCipher: z.boolean().default(false),
}).strict();
export type ProofWorkerStart = z.infer<typeof proofWorkerStartSchema>;
export const proofSourceApprovalSchema = z.object({
  kind: z.literal("source_approved"),
  source: z.object({
    policyVersion: z.literal(sourcePolicyVersion), requestHash: proofRequestHashSchema,
    url: z.string().max(2048), hostname: z.string().max(253), method: z.enum(["GET", "POST"]),
    headers: z.record(z.string().max(128), z.string().max(512)), body: z.string().max(16_384),
    claims: z.array(claimSchema).min(1).max(16), recipient: walletAddressSchema,
    verifierNetwork: z.string().max(64).optional(), templateId: z.string().max(128).optional(),
    profileId: z.string().max(256).optional(), profileRevision: z.string().max(256).optional(),
    sourceRules: z.array(z.object({ id: z.string().max(256), revision: z.string().max(256), requireDnssec: z.boolean() }).strict()).max(64),
    credentialRef: z.string().max(256).optional(),
    addresses: z.array(z.object({ address: z.string().max(128).refine(isPublicDestination),
      family: z.union([z.literal(4), z.literal(6)]), ttl: z.number().finite().nonnegative() }).strict()).min(1).max(64),
    dnssec: z.enum(["secure", "insecure", "unavailable"]), validatedAt: millis, destinationExpiresAt: millis,
    redirectPolicy: z.literal("reject"),
  }).strict(),
}).strict();
export const proofWorkerResultSchema = z.object({
  kind: z.literal("proof"), proof: attestationSchema, response: checkedResponseSchema,
  sourceValidation: sourceValidationSchema, sdkSignatureValid: z.literal(true),
}).strict();
export type ProofWorkerResult = z.infer<typeof proofWorkerResultSchema>;
export const proofWorkerMessageSchema = z.discriminatedUnion("kind", [
  proofWorkerResultSchema,
  z.object({ kind: z.literal("source_request") }).strict(),
  z.object({ kind: z.literal("stage"), stage: proofWorkerStageSchema }).strict(),
  z.object({ kind: z.literal("failure"),
    code: z.enum(Object.keys(proofExecutionErrors) as [ProofExecutionCode, ...ProofExecutionCode[]]),
  }).strict(),
  z.object({ kind: z.literal("source_failure"), code: z.string().max(64).refine(isSourcePolicyErrorCode),
    status: z.union([z.literal(400), z.literal(422), z.literal(429), z.literal(499), z.literal(502), z.literal(503), z.literal(504)]),
  }).strict(),
]);

export function publicProofContext(jobId: string, source: Pick<PreparedSource, "requestHash" | "policyVersion">) {
  return Object.freeze({ attestdnsJob: jobId, requestHash: source.requestHash, sourcePolicyVersion: source.policyVersion });
}

/** Authenticated and registered source modes use their own qualified flows. */
export function requireHeadlessPublicSource(request: z.infer<typeof verifyRequestSchema>): void {
  if (request.method !== "GET" || request.templateId || request.sourceProfileId || request.credentialRef) {
    throw new ProofExecutionError("proof_source_flow_required");
  }
}
