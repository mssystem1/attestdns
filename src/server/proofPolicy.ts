import { z } from "zod";
import type { Claim } from "../shared/contracts.js";
import { domainProofQuery, readDnsProofResponse } from "../shared/domainProof.js";
import { attestationSchema, type PrimusAttestation } from "./primusVerifier.js";

export interface ExpectedProof {
  sourceUrl: string;
  method: "GET" | "POST";
  recipient: string;
  claims: ReadonlyArray<Readonly<Claim>>;
  context: Readonly<Record<string, string>>;
  algorithmType: "proxytls" | "mpctls";
  notBeforeMs: number;
  maxAgeMs: number;
  /** Exact signed metadata permitted by the qualified source profile. Never redact it after signing. */
  signedHeader: string;
  signedBody: string;
}
export type CheckedClaim =
  | { name: string; operation: "reveal"; value: string }
  | { name: string; operation: "equals" | "gte"; assertion: "satisfied" };
export class ProofPolicyError extends Error {
  constructor(readonly code:
    "proof_invalid" | "proof_source_mismatch" | "proof_recipient_mismatch" | "proof_selectors_mismatch" |
    "proof_context_mismatch" | "proof_expired" | "proof_conditions_mismatch" | "proof_disclosure_mismatch") {
    super(code);
  }
}

const conditionSchema = z.object({
  op: z.enum(["REVEAL_STRING", "STREQ", ">="]),
  field: z.string().max(512),
  reveal_id: z.string().max(64),
  value: z.string().max(512).optional(),
}).strict();
const contextSchema = z.record(z.string(), z.string().max(512));

function parseJson(text: string, failure: ProofPolicyError["code"]): unknown {
  try { return JSON.parse(text); } catch { throw new ProofPolicyError(failure); }
}

/** Business-policy checks only. Callers must independently verify the original Primus signature as well. */
export function checkAttestationPolicy(artifact: unknown, expected: ExpectedProof, now = Date.now()): {
  proof: PrimusAttestation; claims: CheckedClaim[];
} {
  const parsed = attestationSchema.safeParse(artifact);
  if (!parsed.success) throw new ProofPolicyError("proof_invalid");
  const proof = parsed.data;
  if (proof.recipient.toLowerCase() !== expected.recipient.toLowerCase()) throw new ProofPolicyError("proof_recipient_mismatch");
  if (proof.request.url !== expected.sourceUrl || proof.request.method !== expected.method ||
    proof.request.header !== expected.signedHeader || proof.request.body !== expected.signedBody) {
    throw new ProofPolicyError("proof_source_mismatch");
  }
  if (!expected.claims.length || expected.claims.length > 16 || new Set(expected.claims.map(claim => claim.name)).size !== expected.claims.length ||
    proof.reponseResolve.length !== expected.claims.length ||
    !proof.reponseResolve.every((selector, index) => selector.keyName === expected.claims[index]!.name &&
      selector.parsePath === expected.claims[index]!.path && selector.parseType === "")) {
    throw new ProofPolicyError("proof_selectors_mismatch");
  }
  const context = contextSchema.safeParse(parseJson(proof.additionParams, "proof_context_mismatch"));
  const expectedContext = { ...expected.context, algorithmType: expected.algorithmType };
  if (!context.success || Object.keys(context.data).length !== Object.keys(expectedContext).length ||
    !Object.entries(expectedContext).every(([key, value]) => context.data[key] === value)) {
    throw new ProofPolicyError("proof_context_mismatch");
  }
  const timestampMs = proof.timestamp >= 1e12 ? proof.timestamp : proof.timestamp * 1000;
  if (!Number.isFinite(now) || !Number.isFinite(expected.notBeforeMs) || !Number.isFinite(expected.maxAgeMs) ||
    expected.maxAgeMs < 0 || timestampMs < expected.notBeforeMs - 60_000 ||
    timestampMs > now + 60_000 || now - timestampMs > expected.maxAgeMs) throw new ProofPolicyError("proof_expired");
  const conditions = z.array(conditionSchema).max(16).safeParse(parseJson(proof.attConditions, "proof_conditions_mismatch"));
  if (!conditions.success || conditions.data.length !== expected.claims.length ||
    !conditions.data.every((condition, index) => {
      const claim = expected.claims[index]!;
      const op = claim.operation === "reveal" ? "REVEAL_STRING" : claim.operation === "equals" ? "STREQ" : ">=";
      return condition.field === claim.path && condition.reveal_id === claim.name && condition.op === op &&
        (claim.operation === "reveal" ? condition.value === undefined || condition.value === "" : condition.value === claim.value);
    })) throw new ProofPolicyError("proof_conditions_mismatch");
  const data = z.record(z.string(), z.string().max(4096)).safeParse(parseJson(proof.data, "proof_disclosure_mismatch"));
  const reveals = expected.claims.filter(claim => claim.operation === "reveal");
  if (!data.success || Object.keys(data.data).length !== reveals.length ||
    !reveals.every(claim => Object.hasOwn(data.data, claim.name))) throw new ProofPolicyError("proof_disclosure_mismatch");
  const dnsQuery = domainProofQuery(expected.sourceUrl, expected.claims);
  const claims: CheckedClaim[] = expected.claims.map(claim => {
    if (claim.operation !== "reveal") return { name: claim.name, operation: claim.operation, assertion: "satisfied" };
    const value = data.data[claim.name]!;
    if (dnsQuery) {
      try { readDnsProofResponse(JSON.parse(value), dnsQuery); }
      catch { throw new ProofPolicyError("proof_disclosure_mismatch"); }
    } else try {
      const decoded: unknown = JSON.parse(value);
      if (decoded !== null && typeof decoded === "object") throw new ProofPolicyError("proof_disclosure_mismatch");
    } catch (error) { if (error instanceof ProofPolicyError) throw error; }
    return { name: claim.name, operation: "reveal", value };
  });
  return { proof, claims };
}

/** SDK verification needs no app secret, algorithm initialization, network call or wallet transaction. */
export async function verifySdkSignature(artifact: unknown): Promise<boolean> {
  const parsed = attestationSchema.safeParse(artifact);
  if (!parsed.success) return false;
  try {
    const { PrimusCoreTLS } = await import("@primuslabs/zktls-core-sdk");
    return new PrimusCoreTLS().verifyAttestation(parsed.data);
  } catch { return false; }
}
