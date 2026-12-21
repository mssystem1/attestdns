import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { readConfiguration } from "./config.js";
import { basePaymentIdentity, PaymentConfigurationError, readBasePaymentConfiguration, readBaseProviderConfiguration } from "./paymentConfig.js";

const key = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
const testCdpSecret = Buffer.concat([Buffer.from(key.d!, "base64url"), Buffer.from(key.x!, "base64url")]).toString("base64");
const environment = {
  ATTESTDNS_ENABLED_NETWORKS: "base", ATTESTDNS_PAY_TO_ADDRESS: "0x" + "1".repeat(40), ATTESTDNS_PRICE_USDC: "0.01",
  CDP_API_KEY_ID: "fixture-key-id", CDP_API_KEY_SECRET: testCdpSecret,
};
const field = (expected: string) => (error: unknown) => error instanceof PaymentConfigurationError && error.field === expected;

test("shared PULSE settings never implicitly enable product fees or choose the product payee", () => {
  assert.equal(readBasePaymentConfiguration({}), undefined);
  const shared = { CDP_API_KEY_ID: "unused", CDP_API_KEY_SECRET: "not-a-key", ENABLED_NETWORKS: "base", PAY_TO_ADDRESS: environment.ATTESTDNS_PAY_TO_ADDRESS };
  assert.equal(readBasePaymentConfiguration(shared), undefined);
  assert.throws(() => readBasePaymentConfiguration({ ...environment, ATTESTDNS_PAY_TO_ADDRESS: undefined, ...shared }), field("ATTESTDNS_PAY_TO_ADDRESS"));
});

test("explicit Base configuration converts the USDC fee exactly and matches PULSE native USDC metadata", () => {
  const config = readBasePaymentConfiguration(environment)!;
  assert.equal(config.chainId, 8453);
  assert.equal(config.asset.address, basePaymentIdentity.asset.address);
  assert.equal(config.asset.decimals, 6);
  assert.equal(config.amount, "10000");
  assert.equal(config.maxTimeoutSeconds, 300);
  assert.equal(Object.isFrozen(config), true);
  assert.equal(Object.isFrozen(config.cdp), true);
  assert.equal(Object.isFrozen(config.rpcUrls), true);
  assert.equal(readBasePaymentConfiguration({ ...environment, ATTESTDNS_PRICE_USDC: "9007199254.740993" })!.amount, "9007199254740993");
  assert.equal(readConfiguration(environment).basePayment!.amount, "10000");
});

test("unqualified networks, missing or zero recipients, invalid USDC prices and lifetimes fail with field names", () => {
  for (const input of ["arbitrum", "base,xlayer", "eip155:8453"]) assert.throws(() => readBasePaymentConfiguration({ ...environment, ATTESTDNS_ENABLED_NETWORKS: input }), field("ATTESTDNS_ENABLED_NETWORKS"));
  for (const input of ["", "0x" + "0".repeat(40), "invalid-recipient"]) assert.throws(() => readBasePaymentConfiguration({ ...environment, ATTESTDNS_PAY_TO_ADDRESS: input }), field("ATTESTDNS_PAY_TO_ADDRESS"));
  for (const input of ["", "0", "0.000000", "-1", "0.0000001", "1.0000000", "1e-2", "00.01", ".01", "0.", "+0.01", "NaN", "Infinity", "1".repeat(25)]) {
    assert.throws(() => readBasePaymentConfiguration({ ...environment, ATTESTDNS_PRICE_USDC: input }), field("ATTESTDNS_PRICE_USDC"));
  }
  for (const input of ["0", "29", "901", "NaN", "300.1", "1e2"]) assert.throws(() => readBasePaymentConfiguration({ ...environment, ATTESTDNS_PAYMENT_TIMEOUT_SECONDS: input }), field("ATTESTDNS_PAYMENT_TIMEOUT_SECONDS"));
});

test("human-readable USDC prices preserve smallest units, trailing zeros and the bounded maximum", () => {
  for (const [price, amount] of [
    ["0.000001", "1"], ["0.01", "10000"], ["0.010000", "10000"], ["0.1", "100000"],
    ["1", "1000000"], ["1.234567", "1234567"], ["9".repeat(24) + ".999999", "9".repeat(30)],
  ]) assert.equal(readBasePaymentConfiguration({ ...environment, ATTESTDNS_PRICE_USDC: price })!.amount, amount);
});

test("a legacy atomic price cannot silently become a whole-USDC price", () => {
  assert.throws(() => readBasePaymentConfiguration({ ...environment, ATTESTDNS_PRICE_USDC: undefined,
    ...{ ATTESTDNS_PRICE_ATOMIC: "10000" } }), field("ATTESTDNS_PRICE_USDC"));
});

test("CDP credentials are confined to the production facilitator endpoint", () => {
  for (const input of [
    "http://api.cdp.coinbase.com/platform/v2/x402", "https://api.cdp.coinbase.com.evil.example/platform/v2/x402",
    "https://private-value@api.cdp.coinbase.com/platform/v2/x402", "https://api.cdp.coinbase.com/platform/v2/other",
    "https://api.cdp.coinbase.com/platform/v2/x402?secret=private-value", "https://api.cdp.coinbase.com/platform/v2/x402#private-value",
  ]) assert.throws(() => readBasePaymentConfiguration({ ...environment, CDP_FACILITATOR_URL: input }), error => {
    assert.ok(field("CDP_FACILITATOR_URL")(error));
    assert.equal((error as Error).message.includes("private-value"), false);
    return true;
  });
  assert.equal(readBasePaymentConfiguration({ ...environment, CDP_FACILITATOR_URL: "https://api.cdp.coinbase.com/platform/v2/x402/" })!.facilitatorUrl,
    "https://api.cdp.coinbase.com/platform/v2/x402");
});

test("both existing PULSE CDP key formats are accepted and malformed material remains out of errors", () => {
  assert.equal(readBaseProviderConfiguration(environment).cdp.keyFormat, "EdDSA");
  const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey;
  assert.equal(readBaseProviderConfiguration({ ...environment, CDP_API_KEY_SECRET: pem.replace(/\n/g, "\\n") }).cdp.keyFormat, "ES256");
  for (const input of ["", "private-secret", Buffer.alloc(63).toString("base64"), "-----BEGIN PRIVATE KEY-----\nprivate-secret\n-----END PRIVATE KEY-----"]) {
    assert.throws(() => readBaseProviderConfiguration({ ...environment, CDP_API_KEY_SECRET: input }), error => {
      assert.ok(field("CDP_API_KEY_SECRET")(error));
      assert.equal((error as Error).message.includes("private-secret"), false);
      return true;
    });
  }
});

test("Base payment RPCs reuse the verifier configuration and exclude unrelated verifier chains", () => {
  const config = readBaseProviderConfiguration({ ...environment, ATTESTDNS_VERIFIER_NETWORKS: "arbitrum", BASE_RPC_URL: "https://rpc.example/base-key", BASE_RPC_FALLBACK_URL: "" });
  assert.deepEqual(config.rpcUrls, ["https://rpc.example/base-key"]);
  assert.throws(() => readBaseProviderConfiguration({ ...environment, BASE_RPC_URL: "http://private-value.example" }), error => {
    assert.match((error as Error).message, /BASE_RPC_URL/);
    assert.equal((error as Error).message.includes("private-value"), false);
    return true;
  });
  assert.throws(() => readBaseProviderConfiguration({ ...environment, BASE_RPC_URL: "", BASE_RPC_FALLBACK_URL: "" }), field("BASE_RPC_URL"));
});

test("payment resource origin comes only from bounded HTTPS server configuration", () => {
  assert.equal(readBasePaymentConfiguration(environment)!.publicOrigin, "https://ai-pulse.tech");
  assert.equal(readBasePaymentConfiguration({ ...environment, ATTESTDNS_PUBLIC_ORIGIN: "https://demo.example/" })!.publicOrigin, "https://demo.example");
  for (const origin of ["http://private-origin.example", "https://private-origin.example/path", "https://private-origin.example?q=value",
    "https://private-origin.example/#fragment", "https://private-value@private-origin.example", "https://private-origin.example:444"]) {
    assert.throws(() => readBasePaymentConfiguration({ ...environment, ATTESTDNS_PUBLIC_ORIGIN: origin }), error => {
      assert.ok(field("ATTESTDNS_PUBLIC_ORIGIN")(error));
      assert.equal((error as Error).message.includes("private-"), false);
      return true;
    });
  }
});
