import { z } from "zod";
import { apiVersion, productName, verifyRequestSchema, walletAddressSchema, websiteCheckSchema, type QuoteRecovery } from "../shared/contracts.js";
import { attestationSchema } from "../server/primusVerifier.js";
import { checkedResponseSchema, sourceValidationSchema } from "../server/publicProofProtocol.js";

export const buyerResource = "https://ai-pulse.tech/attestdns/api/verify";
export const buyerApiBase = "https://www.ai-pulse.tech/attestdns/api";
export const nativeBaseUsdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const buyerErrors = {
  buyer_configuration_invalid: "Review the buyer API, merchant, budget and timeout settings.",
  buyer_request_invalid: "Use a supported public HTTPS source and claim.",
  buyer_journal_invalid: "The private buyer journal is invalid. Preserve it for recovery.",
  buyer_journal_locked: "Another live process owns this buyer journal.",
  buyer_journal_unavailable: "The private buyer journal could not be saved. No new authorization will be submitted.",
  buyer_request_changed: "Use the original request and merchant when recovering this journal.",
  buyer_signer_required: "A buyer signer is required for a new purchase.",
  buyer_authorization_uncertain: "A signing attempt was interrupted. Preserve this journal; do not authorize again automatically.",
  buyer_quote_invalid: "The service returned inconsistent or unsupported quote terms.",
  buyer_budget_exceeded: "The quoted amount exceeds the approved USDC budget.",
  buyer_quote_expired: "The original quote expired. Preserve its journal for recovery.",
  buyer_network_unavailable: "The service request could not be confirmed. Resume the original journal.",
  buyer_http_rejected: "The service rejected this request. Preserve the original journal.",
  buyer_response_invalid: "The service returned an unsupported response.",
  buyer_pending: "The job is still pending. Resume this journal without a new payment.",
  buyer_job_failed: "The original job stopped. No automatic new purchase was made.",
  buyer_receipt_invalid: "The receipt did not match the original source, recipient, claims or payment.",
  buyer_verifier_unavailable: "Independent Base verification is unavailable. Resume the original journal.",
} as const;
export type BuyerCode = keyof typeof buyerErrors;
export class BuyerError extends Error {
  constructor(readonly code: BuyerCode, readonly quoteFailure?: {
    code: string; message: string; paymentState: "not_requested"; retryable: boolean; upstreamStatus?: number; recovery?: QuoteRecovery;
  }) { super(buyerErrors[code]); this.name = "BuyerError"; }
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const txHash = z.string().regex(/^0x[a-fA-F0-9]{64}$/);
const capability = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const buyerTermsSchema = z.object({
  scheme: z.literal("exact"), network: z.literal("eip155:8453"), asset: walletAddressSchema,
  amount: z.string().regex(/^[1-9]\d{0,29}$/), payTo: walletAddressSchema,
  maxTimeoutSeconds: z.number().int().min(30).max(900),
  extra: z.object({ name: z.literal("USD Coin"), version: z.literal("2"), assetTransferMethod: z.literal("eip3009") }).strict(),
}).strict();
export const buyerProtocolSchema = z.object({
  x402Version: z.literal(2), resource: z.object({ url: z.literal(buyerResource), description: z.string().max(512), mimeType: z.literal("application/json") }).strict(),
  accepts: z.array(buyerTermsSchema).length(1),
}).strict();
export const buyerQuoteSchema = z.object({
  id: z.string().regex(/^attq_[a-f0-9]{32}$/), jobId: z.string().regex(/^att_[a-f0-9]{32}$/),
  requestHash: hash, expiresAt: time, protocol: buyerProtocolSchema,
}).strict();
const baseProofVerification = z.object({ network: z.literal("eip155:8453"), verifier: walletAddressSchema,
  blockNumber: z.string().regex(/^(?:0|[1-9]\d{0,29})$/), valid: z.literal(true) }).strict();
export const buyerReceiptSchema = z.object({
  apiVersion: z.literal(apiVersion), product: z.literal(productName), id: z.string().regex(/^att_[a-f0-9]{32}$/),
  request: verifyRequestSchema, requestHash: hash, proof: attestationSchema,
  claims: z.array(z.union([
    z.object({ name: z.string().max(64), operation: z.literal("reveal"), value: z.string().max(4096) }).strict(),
    z.object({ name: z.string().max(64), operation: z.enum(["equals", "gte"]), assertion: z.literal("satisfied") }).strict(),
  ])).min(1).max(16),
  verification: baseProofVerification,
  domain: z.object({
    dnsProofs: z.array(z.object({ proof: attestationSchema, requestHash: hash, verification: baseProofVerification }).strict()).length(2),
    website: websiteCheckSchema.optional(), connectionError: z.string().max(1024).optional(),
  }).strict().optional(),
  observations: z.object({ source: sourceValidationSchema, response: checkedResponseSchema }).strict(),
  payment: z.object({ success: z.literal(true), network: z.literal("eip155:8453"), payer: walletAddressSchema,
    transaction: txHash, amount: z.string().regex(/^[1-9]\d{0,29}$/), blockNumber: z.string().regex(/^\d{1,30}$/) }).strict(),
  createdAt: z.string().datetime(), completedAt: z.string().datetime(), paymentResponseHeader: z.string().max(16384),
}).strict();
export const buyerReportSchema = z.object({
  reportVersion: z.literal("1.0.0"), id: z.string().regex(/^att_[a-f0-9]{32}$/), kind: z.enum(["website", "data"]),
  title: z.string().max(128), sourceUrl: z.string().max(2048), observedAt: z.string().datetime(), completedAt: z.string().datetime(),
  status: z.enum(["observed", "unavailable"]), summary: z.string().max(1024), scope: z.string().max(1024),
  findings: z.array(z.object({ key: z.string().max(64), label: z.string().max(128), result: z.string().max(1024),
    outcome: z.enum(["observed", "unavailable"]) }).strict()).min(1).max(16),
  evidence: z.object({ requestHash: hash, payment: buyerReceiptSchema.shape.payment,
    website: websiteCheckSchema.optional(), errorCode: z.string().max(128).optional() }).strict(),
}).strict();
export const buyerStateSchema = z.object({
  version: z.literal(1), phase: z.enum(["prepared", "signing", "authorized", "completed", "terminal"]),
  apiBase: z.string().url(), buyer: walletAddressSchema, expectedPayTo: walletAddressSchema,
  maxAmount: z.string().regex(/^[1-9]\d{0,29}$/), request: verifyRequestSchema,
  idempotencyKey: capability, recoveryToken: capability, createdAt: time,
  quote: buyerQuoteSchema.optional(), paymentHeader: z.string().max(16384).regex(/^[A-Za-z0-9+/]+={0,2}$/).optional(),
  authorizationNonce: txHash.optional(), receipt: buyerReceiptSchema.optional(), report: buyerReportSchema.optional(),
}).strict().superRefine((state, context) => {
  if (state.phase !== "prepared" && !state.quote || state.phase === "completed" && ((!state.receipt && !state.report) || !state.authorizationNonce)) {
    context.addIssue({ code: "custom", message: "Missing purchase recovery data" });
  }
});
export type BuyerState = z.infer<typeof buyerStateSchema>;
export type BuyerReceipt = z.infer<typeof buyerReceiptSchema>;
export type BuyerReport = z.infer<typeof buyerReportSchema>;
export type BuyerQuote = z.infer<typeof buyerQuoteSchema>;

export function usdcAtomic(value: string): string {
  if (!/^(?:0|[1-9]\d{0,23})(?:\.\d{1,6})?$/.test(value)) throw new BuyerError("buyer_configuration_invalid");
  const [whole, fraction = ""] = value.split(".");
  const amount = BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
  if (amount <= 0n) throw new BuyerError("buyer_configuration_invalid");
  return amount.toString();
}
export const sameAddress = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
