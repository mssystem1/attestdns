import { createHash, randomBytes } from "node:crypto";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader } from "@x402/core/http";
import { PaymentPayloadV2Schema } from "@x402/core/schemas";
import type { PaymentPayload, PaymentRequired, PaymentRequirements, VerifyResponse } from "@x402/core/types";
import { x402ExactPermit2ProxyAddress } from "@x402/evm";
import { z } from "zod";
import { walletAddressSchema } from "../shared/contracts.js";
import type { PaymentConfiguration } from "./paymentConfig.js";
import type { PreparedSource } from "./sourcePolicy.js";

const messages = {
  payment_quote_invalid: "Request a new payment quote.",
  payment_quote_expired: "The quote expired. Review updated terms before signing.",
  payment_request_changed: "The request changed. Review a new quote before signing.",
  payment_source_stale: "Validate the source again before authorizing payment.",
  payment_payload_invalid: "Provide a supported x402 v2 payment authorization.",
  payment_terms_mismatch: "The payment does not match the reviewed network, asset, recipient or fee.",
  payment_authorization_expired: "The payment authorization expired. Review updated terms before signing.",
  payment_authorization_window: "Use a payment authorization within the quoted time limit.",
  payment_rejected: "The payment authorization was rejected. Check the payment balance and reviewed terms.",
  payment_payer_mismatch: "The payment verifier did not confirm the authorization's payer.",
  payment_facilitator_unavailable: "The payment verifier is unavailable. Retry the same request.",
  payment_facilitator_timeout: "The payment verifier timed out. Retry the same request.",
  payment_facilitator_auth_denied: "The payment provider configuration needs attention.",
  payment_cancelled: "Payment verification was cancelled.",
} as const;
export class BasePaymentError extends Error {
  constructor(readonly code: keyof typeof messages) { super(messages[code]); this.name = "BasePaymentError"; }
  get retryable() { return ["payment_facilitator_unavailable", "payment_facilitator_timeout", "payment_cancelled"].includes(this.code); }
}

const uintPattern = /^(?:0|[1-9][0-9]{0,77})$/;
const uint = z.string().max(78).refine(value => uintPattern.test(value) && BigInt(value) < 2n ** 256n);
const authorizationSchema = z.object({
  from: walletAddressSchema, to: walletAddressSchema, value: uint,
  validAfter: uint, validBefore: uint, nonce: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
}).strict();
const signatureSchema = z.string().min(4).max(8194).regex(/^0x(?:[0-9a-fA-F]{2})+$/);
const exactPayloadSchema = z.object({ authorization: authorizationSchema, signature: signatureSchema }).strict();
const permit2PayloadSchema = z.object({
  signature: signatureSchema,
  permit2Authorization: z.object({
    from: walletAddressSchema, spender: walletAddressSchema, nonce: uint, deadline: uint,
    permitted: z.object({ token: walletAddressSchema, amount: uint }).strict(),
    witness: z.object({ to: walletAddressSchema, validAfter: uint }).strict(),
  }).strict(),
}).strict();
const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
const sameAddress = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
export const marketplaceReportPath = "/marketplace/report";
export const bnbMarketplaceReportPath = "/marketplace/bnb/report";
export const bnbMarketplaceJobsPath = "/marketplace/bnb/jobs";
export const marketplaceReportUrl = "https://attestdns.vercel.app/attestdns/api" + marketplaceReportPath;
export const bnbMarketplaceReportUrl = "https://attestdns.vercel.app/attestdns/api" + bnbMarketplaceReportPath;
export function paymentResourceUrl(configuration: PaymentConfiguration, marketplace = false) {
  if (configuration.network === "bnb") return bnbMarketplaceReportUrl;
  return marketplace ? marketplaceReportUrl : configuration.publicOrigin + "/attestdns/api/verify";
}

export interface BasePaymentQuote {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly recipient: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly resource: Readonly<{ url: string; description: string; mimeType: string }>;
  readonly requirements: PaymentRequirements;
}

/** Called only after source preparation. Persistence and capability gates belong to the job orchestrator. */
export function createBasePaymentQuote(configuration: PaymentConfiguration, source: PreparedSource,
  idempotencyKey: string, now = Date.now(), marketplace = false): BasePaymentQuote {
  if (!idempotencyKeySchema.safeParse(idempotencyKey).success || !Number.isSafeInteger(now) || now < 0 ||
    source.validatedAt > now || source.destinationExpiresAt <= now || !/^[a-f0-9]{64}$/.test(source.requestHash)) {
    throw new BasePaymentError("payment_quote_invalid");
  }
  const requirements: PaymentRequirements = Object.freeze({
    scheme: "exact", network: configuration.caip2, asset: configuration.asset.address,
    amount: configuration.amount, payTo: configuration.payTo, maxTimeoutSeconds: configuration.maxTimeoutSeconds,
    extra: Object.freeze(configuration.network === "bnb" ? { assetTransferMethod: "permit2" }
      : { name: configuration.asset.name, version: configuration.asset.version, assetTransferMethod: "eip3009" }),
  });
  return Object.freeze({ id: "attq_" + randomBytes(16).toString("hex"), idempotencyKey, requestHash: source.requestHash,
    recipient: source.recipient, createdAt: now, expiresAt: now + configuration.maxTimeoutSeconds * 1000,
    resource: Object.freeze({ url: paymentResourceUrl(configuration, marketplace), description: "AttestDNS source verification report", mimeType: "application/json" }),
    requirements });
}

export function basePaymentChallenge(quote: BasePaymentQuote) {
  const protocol: PaymentRequired = { x402Version: 2, resource: { ...quote.resource }, accepts: [{ ...quote.requirements, extra: { ...quote.requirements.extra } }] };
  return { headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(protocol), "ATTESTDNS-QUOTE": quote.id },
    body: { ...protocol, quote: { id: quote.id, expiresAt: new Date(quote.expiresAt).toISOString(), requestHash: quote.requestHash } } };
}

export interface BasePaymentVerification {
  readonly payer: string;
  /** Token authorization identity, independent of signature bytes, quote ID and receipt recipient. Claim durably before execution. */
  readonly authorizationId: string;
  readonly quoteId: string;
  readonly paymentPayload: PaymentPayload;
  readonly requirements: PaymentRequirements;
}
export type VerifyBaseAuthorization = (payload: PaymentPayload, requirements: PaymentRequirements,
  options?: { signal?: AbortSignal }) => Promise<VerifyResponse>;

export function readBnbAuthorization(payment: BasePaymentVerification) {
  return permit2PayloadSchema.parse(payment.paymentPayload.payload).permit2Authorization;
}

export function paymentAuthorizationDeadline(payment: BasePaymentVerification) {
  if (payment.requirements.network === "eip155:56") return readBnbAuthorization(payment).deadline;
  return (payment.paymentPayload.payload as { authorization: { validBefore: string } }).authorization.validBefore;
}

function reviewedAuthorization(payload: unknown, requirements: PaymentRequirements) {
  if (requirements.network === "eip155:56") {
    const exact = permit2PayloadSchema.safeParse(payload);
    if (!exact.success) throw new BasePaymentError("payment_payload_invalid");
    const authorization = exact.data.permit2Authorization;
    if (!sameAddress(authorization.spender, x402ExactPermit2ProxyAddress) || !sameAddress(authorization.witness.to, requirements.payTo) ||
      !sameAddress(authorization.permitted.token, requirements.asset) || authorization.permitted.amount !== requirements.amount) {
      throw new BasePaymentError("payment_terms_mismatch");
    }
    Object.freeze(authorization.permitted);
    Object.freeze(authorization.witness);
    Object.freeze(authorization);
    // Permit2 signature-transfer nonces are shared by the owner's tokens on each chain.
    return { payload: Object.freeze(exact.data), payer: authorization.from, validAfter: authorization.witness.validAfter,
      validBefore: authorization.deadline, method: "permit2", identity: [requirements.network, authorization.from.toLowerCase(), authorization.nonce] };
  }
  const exact = exactPayloadSchema.safeParse(payload);
  if (!exact.success) throw new BasePaymentError("payment_payload_invalid");
  const authorization = exact.data.authorization;
  if (!sameAddress(authorization.to, requirements.payTo) || authorization.value !== requirements.amount) throw new BasePaymentError("payment_terms_mismatch");
  Object.freeze(authorization);
  return { payload: Object.freeze(exact.data), payer: authorization.from, validAfter: authorization.validAfter,
    validBefore: authorization.validBefore, method: "eip3009",
    identity: [requirements.network, requirements.asset.toLowerCase(), authorization.from.toLowerCase(), authorization.nonce.toLowerCase()] };
}

/** Verify the reviewed authorization. The coordinator claims its nonce durably before settlement. */
export async function verifyBasePayment(input: {
  quote: BasePaymentQuote; source: PreparedSource; idempotencyKey: string; paymentHeader: string;
}, verify: VerifyBaseAuthorization, options: { now?: number; signal?: AbortSignal } = {}): Promise<BasePaymentVerification> {
  const { quote, source } = input;
  const now = options.now ?? Date.now();
  if (options.signal?.aborted) throw new BasePaymentError("payment_cancelled");
  if (!Number.isSafeInteger(now) || now < quote.createdAt || now >= quote.expiresAt) throw new BasePaymentError("payment_quote_expired");
  if (source.validatedAt > now || source.destinationExpiresAt <= now) throw new BasePaymentError("payment_source_stale");
  if (input.idempotencyKey !== quote.idempotencyKey || source.requestHash !== quote.requestHash || !sameAddress(source.recipient, quote.recipient)) {
    throw new BasePaymentError("payment_request_changed");
  }
  let parsed: z.infer<typeof PaymentPayloadV2Schema>;
  try {
    const header = input.paymentHeader;
    if (!header || header.length > 16_384 || !/^[A-Za-z0-9+/]+={0,2}$/.test(header) || Buffer.from(header, "base64").toString("base64") !== header) throw new Error();
    const decoded = PaymentPayloadV2Schema.safeParse(decodePaymentSignatureHeader(header));
    if (!decoded.success) throw new Error();
    parsed = decoded.data;
  } catch { throw new BasePaymentError("payment_payload_invalid"); }
  const requirements = quote.requirements;
  const accepted = parsed.accepted;
  const extra = Object.entries(requirements.extra);
  const sameExtra = accepted.extra && Object.keys(accepted.extra).length === extra.length &&
    extra.every(([key, value]) => accepted.extra?.[key] === value);
  if (parsed.resource?.url !== quote.resource.url || accepted.scheme !== "exact" ||
    (requirements.network !== "eip155:8453" && requirements.network !== "eip155:56") ||
    accepted.network !== requirements.network || !sameAddress(accepted.asset, requirements.asset) || !sameAddress(accepted.payTo, requirements.payTo) ||
    accepted.amount !== requirements.amount || accepted.maxTimeoutSeconds !== requirements.maxTimeoutSeconds || !sameExtra) {
    throw new BasePaymentError("payment_terms_mismatch");
  }
  if (parsed.extensions && Object.keys(parsed.extensions).length) throw new BasePaymentError("payment_payload_invalid");
  const authorization = reviewedAuthorization(parsed.payload, requirements);
  const seconds = BigInt(Math.floor(now / 1000));
  if (BigInt(authorization.validBefore) <= seconds) throw new BasePaymentError("payment_authorization_expired");
  // Standard clients calculate validBefore at signing time. Bound their lifetime even after a long wallet review.
  if (BigInt(authorization.validAfter) > seconds || BigInt(authorization.validBefore) > seconds + BigInt(requirements.maxTimeoutSeconds) + 15n ||
    BigInt(authorization.validAfter) >= BigInt(authorization.validBefore)) throw new BasePaymentError("payment_authorization_window");
  const payload: PaymentPayload = Object.freeze({ x402Version: 2, resource: Object.freeze({ ...quote.resource }),
    accepted: Object.freeze({ ...requirements, extra: Object.freeze({ ...requirements.extra }) }), payload: authorization.payload });
  let result: VerifyResponse;
  try { result = await verify(payload, requirements, { signal: options.signal }); }
  catch (error) { throw error instanceof BasePaymentError ? error : new BasePaymentError("payment_facilitator_unavailable"); }
  if (options.signal?.aborted) throw new BasePaymentError("payment_cancelled");
  if (BigInt(authorization.validBefore) <= BigInt(Math.floor((options.now ?? Date.now()) / 1000))) throw new BasePaymentError("payment_authorization_expired");
  if (!result || result.isValid !== true) throw new BasePaymentError("payment_rejected");
  if (!walletAddressSchema.safeParse(result.payer).success || !sameAddress(result.payer!, authorization.payer)) throw new BasePaymentError("payment_payer_mismatch");
  const authorizationId = authorization.method + "_" + createHash("sha256").update(JSON.stringify(authorization.identity)).digest("hex");
  return Object.freeze({ payer: result.payer!.toLowerCase(), authorizationId, quoteId: quote.id, paymentPayload: payload, requirements });
}
