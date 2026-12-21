import { generateKeyPairSync } from "node:crypto";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { verifyRequestSchema } from "../shared/contracts.js";
import { basePaymentChallenge, createBasePaymentQuote, type VerifyBaseAuthorization } from "../server/basePayment.js";
import { readBasePaymentConfiguration } from "../server/paymentConfig.js";
import { SourcePolicy } from "../server/sourcePolicy.js";

const cdpKey = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
const cdpSecret = Buffer.concat([Buffer.from(cdpKey.d!, "base64url"), Buffer.from(cdpKey.x!, "base64url")]).toString("base64");
export const fixturePaymentConfiguration = readBasePaymentConfiguration({
  ATTESTDNS_ENABLED_NETWORKS: "base", ATTESTDNS_PAY_TO_ADDRESS: "0x" + "2".repeat(40), ATTESTDNS_PRICE_ATOMIC: "10000",
  CDP_API_KEY_ID: "fixture-only", CDP_API_KEY_SECRET: cdpSecret,
})!;

/** Ephemeral keys and local fixtures only. No network provider or balance is needed for a typed authorization. */
export async function basePaymentFixture() {
  const now = Date.now();
  const account = privateKeyToAccount(generatePrivateKey());
  const signedMessages: Parameters<typeof account.signTypedData>[0][] = [];
  const policy = new SourcePolicy({ now: () => now, resolve: async () => ({
    addresses: [{ address: "93.184.215.14", family: 4, ttl: 30 }], dnssec: "secure",
  }) });
  const source = await policy.prepare(verifyRequestSchema.parse({
    targetUrl: "https://example.com/record?customer=private-customer", parsePath: "$.status", recipient: "0x" + "1".repeat(40),
  }));
  const idempotencyKey = "fixture_request_key_1234";
  const quote = createBasePaymentQuote(fixturePaymentConfiguration, source, idempotencyKey, now);
  const challenge = basePaymentChallenge(quote);
  const client = new x402Client().register("eip155:8453", new ExactEvmScheme({
    address: account.address,
    signTypedData: async message => { signedMessages.push(message as Parameters<typeof account.signTypedData>[0]); return account.signTypedData(message as Parameters<typeof account.signTypedData>[0]); },
  }));
  const payload = await client.createPaymentPayload(decodePaymentRequiredHeader(challenge.headers["PAYMENT-REQUIRED"]));
  const header = (value: PaymentPayload = payload) => encodePaymentSignatureHeader(value);
  const verify: VerifyBaseAuthorization = async () => ({ isValid: true, payer: account.address });
  return { now, account, signedMessages, policy, source, idempotencyKey, quote, challenge, payload, header, verify,
    input: { quote, source, idempotencyKey, paymentHeader: header() } };
}
