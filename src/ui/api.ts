import { quoteRecoverySchema, type VerifyRequest, type Claim, type QuoteRecovery } from "../shared/contracts";
import type { ReportInput } from "../shared/report";
export type { Claim, VerifyRequest };
export const baseAsset = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const host = typeof window === "undefined" ? "" : window.location.hostname;
// Send checkout POSTs directly to the API when PULSE serves the product through a static rewrite.
export const apiBase = ["ai-pulse.tech", "www.ai-pulse.tech"].includes(host)
  ? "https://attestdns.vercel.app/attestdns/api"
  : "/attestdns/api";
export interface UiJob { id: string; stage: string; sourceHost: string; createdAt: string; updatedAt: string; retryable: boolean;
  paymentState: string; error?: { code: string; message: string }; pollUrl: string; receiptUrl: string;
  reportType?: "website" | "data" | "domain"; reportStatus?: "observed" | "verified" | "unavailable" }
export interface Receipt { id: string; request: VerifyRequest; proof: Record<string, unknown>; claims: Array<{ name: string; operation: string; value?: string; assertion?: string }>;
  verification: { network: string; verifier: string; blockNumber: string; valid: boolean };
  payment: { transaction: string; amount: string; network: string }; completedAt: string; requestHash: string;
  domain?: ReportInput["domain"] }
export interface Review { request: VerifyRequest; idempotencyKey: string; recoveryToken: string; quoteId: string; expiresAt: number; jobId: string;
  terms: { network: string; asset: string; amount: string; payTo: string }; }
export const usdc = (atomic: string) => { const value = BigInt(atomic); const fraction = (value % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, ""); return (value / 1_000_000n).toString() + (fraction ? "." + fraction : ""); };
export function freshToken() { return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
export class ApiRequestError extends Error {
  constructor(message: string, readonly recovery?: QuoteRecovery) { super(message); this.name = "ApiRequestError"; }
}
export async function jsonRequest(path: string, init: RequestInit = {}) {
  const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
  const response = await fetch(apiBase + path, { ...init, cache: "no-store", credentials: "omit", headers: { Accept: "application/json", ...init.headers }, signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok && response.status !== 402) {
    const recovery = quoteRecoverySchema.safeParse(data.error?.recovery);
    throw new ApiRequestError(typeof data.error?.message === "string" ? data.error.message : "AttestDNS is unavailable. Retry the same job.",
      data.error?.paymentState === "not_requested" && recovery.success ? recovery.data : undefined);
  }
  return { response, data };
}
export const accessHeaders = (recoveryToken?: string, session?: string): Record<string, string> => ({
  ...(recoveryToken ? { "PULSE-RECOVERY-TOKEN": recoveryToken } : {}), ...(session ? { Authorization: "Bearer " + session } : {}),
});
export async function reviewRequest(request: VerifyRequest): Promise<Review> {
  const idempotencyKey = crypto.randomUUID(); const recoveryToken = freshToken();
  const { response, data } = await jsonRequest("/verify", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey, ...accessHeaders(recoveryToken) }, body: JSON.stringify(request) });
  const terms = data.accepts?.[0];
  if (response.status !== 402 || data.x402Version !== 2 || data.accepts?.length !== 1 || terms?.scheme !== "exact" ||
    terms.network !== "eip155:8453" || terms.asset?.toLowerCase() !== baseAsset.toLowerCase() || !/^[1-9]\d{0,29}$/.test(terms.amount) ||
    !/^0x(?!0{40}$)[a-fA-F0-9]{40}$/.test(terms.payTo) || data.resource?.url !== "https://ai-pulse.tech/attestdns/api/verify" ||
    !/^att_[a-f0-9]{32}$/.test(data.quote?.jobId) || !/^attq_[a-f0-9]{32}$/.test(data.quote?.id) || !Number.isFinite(Date.parse(data.quote?.expiresAt))) throw new Error("The service returned unsupported payment terms. No signature was requested.");
  return { request, idempotencyKey, recoveryToken, terms, quoteId: data.quote.id, expiresAt: Date.parse(data.quote.expiresAt), jobId: data.quote.jobId };
}
