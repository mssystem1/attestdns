import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { PaymentPayloadV2Schema } from "@x402/core/schemas";
import type { PaymentRequired } from "@x402/core/types";
import { BasePaymentError, type BasePaymentQuote } from "./basePayment.js";
import type { PaymentNetwork } from "./paymentConfig.js";

const continuationKey = "attestdnsQuote";
const continuationPattern = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})\.(attq_[a-f0-9]{32})$/;

/** Standard buyers echo accepted.extra alongside the payment signature. */
export function marketplaceChallenge(quote: BasePaymentQuote, idempotencyKey: string, recoveryToken: string) {
  const protocol: PaymentRequired = {
    x402Version: 2, resource: { ...quote.resource },
    accepts: [{ ...quote.requirements, extra: {
      ...quote.requirements.extra,
      [continuationKey]: idempotencyKey + "." + recoveryToken + "." + quote.id,
    } }],
  };
  return { protocol, header: encodePaymentRequiredHeader(protocol) };
}

export function marketplaceAuthorization(header: string, expectedNetwork: PaymentNetwork = "eip155:8453") {
  try {
    if (header.length > 16_384 || Buffer.from(header, "base64").toString("base64") !== header) throw new Error();
    const signed = PaymentPayloadV2Schema.parse(decodePaymentSignatureHeader(header));
    const network = signed.accepted.network;
    if (network !== expectedNetwork) throw new BasePaymentError("payment_terms_mismatch");
    const extra = { ...signed.accepted.extra };
    const continuation = extra[continuationKey];
    if (typeof continuation !== "string") throw new Error();
    const match = continuationPattern.exec(continuation);
    if (!match) throw new Error();
    delete extra[continuationKey];
    // Keep the recovery capability out of the facilitator request and stored payment payload.
    return { idempotencyKey: match[1]!, recoveryToken: match[2]!, quoteId: match[3]!,
      paymentHeader: encodePaymentSignatureHeader({ ...signed, extensions: signed.extensions ?? undefined,
        accepted: { ...signed.accepted, network, extra } }) };
  } catch (error) {
    if (error instanceof BasePaymentError) throw error;
    throw new BasePaymentError("payment_payload_invalid");
  }
}
