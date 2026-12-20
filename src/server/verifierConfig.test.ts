import assert from "node:assert/strict";
import { test } from "node:test";
import { readVerifierConfiguration } from "./verifierConfig.js";

test("default Base verifier reuses the official deployment and the existing PULSE RPC names", () => {
  const [base] = readVerifierConfiguration({ BASE_RPC_URL: "https://rpc.example.com/base" });
  assert.equal(base.chainId, 8453);
  assert.equal(base.address, "0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE");
  assert.equal(base.rpcUrls[0], "https://rpc.example.com/base");
});
test("configured verifier chains are distinct from payment networks and permit an empty set", () => {
  assert.deepEqual(readVerifierConfiguration({ ATTESTDNS_VERIFIER_NETWORKS: "" }), []);
  const entries = readVerifierConfiguration({ ATTESTDNS_VERIFIER_NETWORKS: "base,arbitrum,xlayer,base" });
  assert.deepEqual(entries.map(entry => entry.chainId), [8453, 42161, 196]);
  assert.throws(() => readVerifierConfiguration({ ATTESTDNS_VERIFIER_NETWORKS: "arc" }), /ATTESTDNS_VERIFIER_NETWORKS/);
});
test("invalid verifier addresses and RPC configuration fail without echoing credential-bearing URLs", () => {
  assert.throws(() => readVerifierConfiguration({ ATTESTDNS_BASE_VERIFIER_ADDRESS: "0x" + "0".repeat(40) }), /ATTESTDNS_BASE_VERIFIER_ADDRESS/);
  assert.throws(() => readVerifierConfiguration({ BASE_RPC_URL: "http://rpc.example.com/private-token" }), error => {
    assert.equal((error as Error).message.includes("private-token"), false);
    return /BASE_RPC_URL/.test((error as Error).message);
  });
});
