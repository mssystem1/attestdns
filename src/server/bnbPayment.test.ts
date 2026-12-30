import assert from "node:assert/strict";
import { test } from "node:test";
import { x402Client } from "@x402/core/client";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import { x402ExactPermit2ProxyABI, x402ExactPermit2ProxyAddress } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbiItem, type Address, type Hex, type TransactionReceipt } from "viem";
import { bnbMarketplaceReportUrl, createBasePaymentQuote, paymentAuthorizationDeadline, readBnbAuthorization, verifyBasePayment } from "./basePayment.js";
import { matchBnbSettlement } from "./bnbSettlement.js";
import { marketplaceAuthorization, marketplaceChallenge } from "./marketplacePayment.js";
import { readBnbPaymentConfiguration } from "./paymentConfig.js";
import { basePaymentFixture, fixturePaymentConfiguration } from "../testing/basePaymentFixture.js";
import { capability } from "./journalStore.js";

const environment = {
  ATTESTDNS_ENABLED_NETWORKS: "base,bnb",
  ATTESTDNS_PAY_TO_ADDRESS: fixturePaymentConfiguration.payTo,
  ATTESTDNS_PRICE_USDT: "0.01",
};

async function bnbFixture() {
  const { account, source, now } = await basePaymentFixture();
  const idempotencyKey = capability();
  const configuration = readBnbPaymentConfiguration(environment)!;
  const quote = createBasePaymentQuote(configuration, source, idempotencyKey, now, true);
  const recoveryToken = capability();
  const challenge = marketplaceChallenge(quote, idempotencyKey, recoveryToken);
  const client = new x402Client().setSpendControls({
    allowedAssets: [{ network: configuration.caip2, asset: configuration.asset.address, maxAmountPerPayment: configuration.amount }],
  }).register("eip155:56", new ExactEvmScheme({
    address: account.address,
    signTypedData: message => account.signTypedData(message as Parameters<typeof account.signTypedData>[0]),
  }));
  const payload = await client.createPaymentPayload(challenge.protocol);
  const encoded = encodePaymentSignatureHeader(payload);
  const paymentInput = marketplaceAuthorization(encoded, "eip155:56");
  const payment = await verifyBasePayment({ ...paymentInput, quote, source }, async () => ({ isValid: true, payer: account.address }), { now });
  return { quote, payment, paymentInput, recoveryToken, encoded, now };
}

test("BNB is enabled explicitly and prices USDT in 18-decimal atomic units", () => {
  assert.equal(readBnbPaymentConfiguration({ ...environment, ATTESTDNS_ENABLED_NETWORKS: "base" }), undefined);
  assert.equal(readBnbPaymentConfiguration(environment)?.amount, "10000000000000000");
  assert.throws(() => readBnbPaymentConfiguration({ ...environment, ATTESTDNS_PRICE_USDT: "0.0000000000000000001" }), /ATTESTDNS_PRICE_USDT/);
});

test("the standard x402 client signs the BNB quote and the authorization stays bound to that rail", async () => {
  const fixture = await bnbFixture();
  assert.equal(fixture.quote.resource.url, bnbMarketplaceReportUrl);
  assert.equal(fixture.paymentInput.recoveryToken, fixture.recoveryToken);
  assert.equal(fixture.payment.requirements.network, "eip155:56");
  assert.equal(fixture.payment.requirements.extra.assetTransferMethod, "permit2");
  assert.equal(readBnbAuthorization(fixture.payment).permitted.amount, "10000000000000000");
  assert.ok(BigInt(paymentAuthorizationDeadline(fixture.payment)) > BigInt(Math.floor(fixture.now / 1000)));
  assert.throws(() => marketplaceAuthorization(fixture.encoded), /reviewed network/);
});

test("BNB settlement binds the transfer and canonical Permit2 call to the original nonce", async () => {
  const { payment } = await bnbFixture();
  const authorization = readBnbAuthorization(payment);
  const from = authorization.from as Address;
  const to = authorization.witness.to as Address;
  const token = authorization.permitted.token as Address;
  const value = BigInt(authorization.permitted.amount);
  const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
  const receipt = {
    transactionHash: ("0x" + "a".repeat(64)) as Hex, status: "success", blockNumber: 70n,
    logs: [{ address: token, topics: encodeEventTopics({ abi: [transfer], eventName: "Transfer", args: { from, to } }),
      data: encodeAbiParameters([{ type: "uint256" }], [value]) }],
  } as TransactionReceipt;
  const transaction = (nonce: bigint) => ({
    to: x402ExactPermit2ProxyAddress,
    input: encodeFunctionData({ abi: x402ExactPermit2ProxyABI, functionName: "settle",
      args: [{ permitted: { token, amount: value }, nonce, deadline: BigInt(authorization.deadline) }, from,
        { to, validAfter: BigInt(authorization.witness.validAfter) }, "0x1234"] }),
  });
  assert.equal(matchBnbSettlement(payment, receipt, transaction(BigInt(authorization.nonce)))?.amount, value.toString());
  assert.equal(matchBnbSettlement(payment, receipt, transaction(BigInt(authorization.nonce) ^ 1n)), null);
  assert.equal(matchBnbSettlement(payment, { ...receipt, logs: [] }, transaction(BigInt(authorization.nonce))), null);
});
