import assert from "node:assert/strict";
import { test } from "node:test";
import { validatePaymentChallenge } from "../pulse/wallet";
import { WEB_NETWORKS } from "../pulse/networks";

test("reused PULSE helper accepts only the reviewed AttestDNS Base terms", () => {
  const payee = "0x" + "2".repeat(40); const path = "https://ai-pulse.tech/attestdns/api/verify";
  const challenge = { x402Version: 2, resource: { url: path }, accepts: [{ scheme: "exact", network: "eip155:8453",
    asset: WEB_NETWORKS.base.payment.address, amount: "10000", payTo: payee }] };
  const check = (value: Parameters<typeof validatePaymentChallenge>[0] = challenge) => validatePaymentChallenge(value, path, "base", WEB_NETWORKS.base, "10000", payee);
  assert.doesNotThrow(() => check());
  for (const patch of [{ amount: "20000" }, { payTo: "0x" + "3".repeat(40) }, { network: "eip155:1" }, { asset: "0x" + "4".repeat(40) }]) {
    assert.throws(() => check({ ...challenge, accepts: [{ ...challenge.accepts[0]!, ...patch }] }));
  }
  assert.throws(() => check({ ...challenge, resource: { url: "https://other.example/attestdns/api/verify" } }));
  assert.throws(() => validatePaymentChallenge(challenge, path, "base", WEB_NETWORKS.base));
});
