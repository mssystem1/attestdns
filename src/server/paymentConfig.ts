import { createPrivateKey } from "node:crypto";
import { getAddress, isAddress, type Address } from "viem";
import { paymentOptionSchema } from "../shared/contracts.js";
import { readVerifierRpcUrls, type VerifierEnvironment } from "./verifierConfig.js";

export const paymentEnvironmentNames = [
  "ATTESTDNS_ENABLED_NETWORKS", "ATTESTDNS_PAY_TO_ADDRESS", "ATTESTDNS_PRICE_USDC", "ATTESTDNS_PAYMENT_TIMEOUT_SECONDS", "ATTESTDNS_PUBLIC_ORIGIN",
  "CDP_FACILITATOR_URL", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET",
] as const;
export type PaymentEnvironment = Partial<Record<typeof paymentEnvironmentNames[number], string>> & VerifierEnvironment;

// Same identity as PULSE packages/config/src/networks.ts NETWORK_REGISTRY.base.
export const basePaymentIdentity = Object.freeze({
  network: "base" as const, caip2: "eip155:8453" as const, chainId: 8453,
  asset: Object.freeze({ address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address,
    symbol: "USDC" as const, decimals: 6 as const, name: "USD Coin" as const, version: "2" as const }),
});
export const cdpFacilitatorUrl = "https://api.cdp.coinbase.com/platform/v2/x402";

export class PaymentConfigurationError extends Error {
  constructor(readonly field: string) {
    super("Review " + field + " in the server environment.");
    this.name = "PaymentConfigurationError";
  }
}
export interface BaseProviderConfiguration {
  readonly network: "base";
  readonly caip2: "eip155:8453";
  readonly chainId: 8453;
  readonly asset: typeof basePaymentIdentity.asset;
  readonly rpcUrls: readonly string[];
  readonly facilitatorUrl: typeof cdpFacilitatorUrl;
  readonly cdp: Readonly<{ keyId: string; keySecret: string; keyFormat: "EdDSA" | "ES256" }>;
}
export interface BasePaymentConfiguration extends BaseProviderConfiguration {
  readonly publicOrigin: string;
  readonly payTo: Address;
  readonly amount: string;
  readonly maxTimeoutSeconds: number;
}

/** Restrict the shared CDP credentials to PULSE's production CDP endpoint. */
function facilitatorUrl(environment: PaymentEnvironment): typeof cdpFacilitatorUrl {
  const input = (environment.CDP_FACILITATOR_URL ?? cdpFacilitatorUrl).trim();
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.hostname !== "api.cdp.coinbase.com" || url.port || url.username || url.password ||
      url.pathname.replace(/\/$/, "") !== "/platform/v2/x402" || url.search || input.includes("#")) throw new Error();
  } catch { throw new PaymentConfigurationError("CDP_FACILITATOR_URL"); }
  return cdpFacilitatorUrl;
}

function credentials(environment: PaymentEnvironment): BaseProviderConfiguration["cdp"] {
  const keyId = environment.CDP_API_KEY_ID?.trim();
  const keySecret = environment.CDP_API_KEY_SECRET?.trim().replace(/\\n/g, "\n");
  if (!keyId || keyId.length > 512 || /[^\x21-\x7e]/.test(keyId)) throw new PaymentConfigurationError("CDP_API_KEY_ID");
  if (!keySecret || keySecret.length > 8192) throw new PaymentConfigurationError("CDP_API_KEY_SECRET");
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(keySecret)) {
    const decoded = Buffer.from(keySecret, "base64");
    const canonical = keySecret.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    if (decoded.length === 64 && decoded.toString("base64url") === canonical) {
      return Object.freeze({ keyId, keySecret, keyFormat: "EdDSA" });
    }
  }
  try {
    const key = createPrivateKey({ key: keySecret, format: "pem", type: "pkcs8" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error();
    return Object.freeze({ keyId, keySecret, keyFormat: "ES256" });
  } catch { throw new PaymentConfigurationError("CDP_API_KEY_SECRET"); }
}

/** Provider-only configuration permits read-only qualification before enabling a product rail. */
export function readBaseProviderConfiguration(environment: PaymentEnvironment): Readonly<BaseProviderConfiguration> {
  const url = facilitatorUrl(environment);
  const cdp = credentials(environment);
  const rpcUrls = readVerifierRpcUrls("base", environment);
  if (!rpcUrls.length) throw new PaymentConfigurationError("BASE_RPC_URL");
  return Object.freeze({ ...basePaymentIdentity, facilitatorUrl: url, rpcUrls, cdp });
}

/** Shared PULSE flags and payee values never implicitly enable AttestDNS charging. */
export function readBasePaymentConfiguration(environment: PaymentEnvironment): Readonly<BasePaymentConfiguration> | undefined {
  const networks = [...new Set((environment.ATTESTDNS_ENABLED_NETWORKS ?? "").split(",").map(value => value.trim()).filter(Boolean))];
  if (networks.some(network => network !== "base")) throw new PaymentConfigurationError("ATTESTDNS_ENABLED_NETWORKS");
  if (!networks.length) return undefined;
  const recipient = environment.ATTESTDNS_PAY_TO_ADDRESS?.trim();
  if (!recipient || !isAddress(recipient) || /^0x0{40}$/i.test(recipient)) throw new PaymentConfigurationError("ATTESTDNS_PAY_TO_ADDRESS");
  const price = environment.ATTESTDNS_PRICE_USDC?.trim();
  if (!/^(?:0|[1-9]\d{0,23})(?:\.\d{1,6})?$/.test(price ?? "")) throw new PaymentConfigurationError("ATTESTDNS_PRICE_USDC");
  const [whole, fraction = ""] = price!.split(".");
  // USDC has six decimals. Convert strings exactly; never round a floating-point price.
  const amount = (BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"))).toString();
  if (!paymentOptionSchema.shape.amount.safeParse(amount).success) throw new PaymentConfigurationError("ATTESTDNS_PRICE_USDC");
  const timeout = environment.ATTESTDNS_PAYMENT_TIMEOUT_SECONDS?.trim() ?? "300";
  if (!/^[0-9]+$/.test(timeout) || Number(timeout) < 30 || Number(timeout) > 900) throw new PaymentConfigurationError("ATTESTDNS_PAYMENT_TIMEOUT_SECONDS");
  let publicOrigin: string;
  try {
    const input = environment.ATTESTDNS_PUBLIC_ORIGIN?.trim() ?? "https://ai-pulse.tech";
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.pathname !== "/" || url.search || input.includes("#")) throw new Error();
    publicOrigin = url.origin;
  } catch { throw new PaymentConfigurationError("ATTESTDNS_PUBLIC_ORIGIN"); }
  return Object.freeze({ ...readBaseProviderConfiguration(environment), publicOrigin, payTo: getAddress(recipient), amount, maxTimeoutSeconds: Number(timeout) });
}
