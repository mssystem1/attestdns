import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkAttestationPolicy, ProofPolicyError, verifySdkSignature, type ExpectedProof } from "./proofPolicy.js";
import { SourcePolicy, sourcePolicyVersion } from "./sourcePolicy.js";
import { verifyRequestSchema } from "../shared/contracts.js";

const load = (scenario: string) => JSON.parse(readFileSync(new URL("../../docs/evidence/primus-public-" + scenario + ".json", import.meta.url), "utf8"));
const reveal = load("reveal").proof;
const predicates = load("predicates").proof;
const expected = (proof: typeof reveal, assertions = false): ExpectedProof => ({
  sourceUrl: "https://jsonplaceholder.typicode.com/todos/1", method: "GET",
  recipient: "0x1111111111111111111111111111111111111111", signedHeader: "", signedBody: "",
  algorithmType: "proxytls", context: { attestdnsQualification: JSON.parse(proof.additionParams).attestdnsQualification },
  notBeforeMs: proof.timestamp - 1000, maxAgeMs: 300_000,
  claims: assertions ? [
    { name: "title", path: "$.title", operation: "equals", value: "delectus aut autem" },
    { name: "taskId", path: "$.id", operation: "gte", value: "1" },
  ] : [
    { name: "title", path: "$.title", operation: "reveal" },
    { name: "taskId", path: "$.id", operation: "reveal" },
  ],
});
const rejects = (code: string) => (error: unknown) => error instanceof ProofPolicyError && error.code === code;

test("real public reveal artifact verifies locally without credentials or network initialization", async () => {
  assert.equal(await verifySdkSignature(reveal), true);
  const result = checkAttestationPolicy(reveal, expected(reveal), reveal.timestamp + 1000);
  assert.deepEqual(result.claims.map(claim => "value" in claim ? claim.value : undefined), ["delectus aut autem", "1"]);
  assert.equal(await verifySdkSignature({ ...reveal, data: reveal.data + " " }), false);
});
test("real predicate artifact carries signed assertions with no disclosed values", async () => {
  assert.equal(await verifySdkSignature(predicates), true);
  const result = checkAttestationPolicy(predicates, expected(predicates, true), predicates.timestamp + 1000);
  assert.deepEqual(result.claims, [
    { name: "title", operation: "equals", assertion: "satisfied" },
    { name: "taskId", operation: "gte", assertion: "satisfied" },
  ]);
  assert.equal(result.proof.data, "{}");
});

test("the observed live WASM transport preserves source identity and an independently verifiable artifact", async () => {
  for (const [name, block] of [["primus-proxy-transport", "73037064"], ["primus-http-response", "73211379"]]) {
    const observed = JSON.parse(readFileSync(new URL("../../docs/evidence/" + name + ".json", import.meta.url), "utf8"));
    const proof = observed.proof;
    assert.equal(await verifySdkSignature(proof), true);
    const policy = expected(proof);
    policy.claims = [{ name: "title", path: "$.title", operation: "reveal" }];
    const checked = checkAttestationPolicy(proof, policy, proof.timestamp + 1000);
    assert.deepEqual(checked.claims, [{ name: "title", operation: "reveal", value: "delectus aut autem" }]);
    assert.equal(observed.verification.network, "eip155:8453");
    assert.equal(observed.verification.blockNumber, block);
    assert.equal(observed.connectionPolicyQualified, false);
    if (name === "primus-http-response") {
      const response = observed.trace.find((event: { kind: string }) => event.kind === "checked_response");
      assert.deepEqual(response, { kind: "checked_response", status: 200, contentType: "application/json", wireBytes: 1107, bodyBytes: 83 });
      assert.equal("body" in response, false);
    }
  }
});
test("a valid signature cannot replace exact source, recipient, context and lifetime checks", () => {
  assert.throws(() => checkAttestationPolicy(reveal, { ...expected(reveal), sourceUrl: "https://example.com" }, reveal.timestamp), rejects("proof_source_mismatch"));
  assert.throws(() => checkAttestationPolicy(reveal, { ...expected(reveal), recipient: "0x" + "2".repeat(40) }, reveal.timestamp), rejects("proof_recipient_mismatch"));
  assert.throws(() => checkAttestationPolicy(reveal, { ...expected(reveal), context: { attestdnsQualification: "another-job" } }, reveal.timestamp), rejects("proof_context_mismatch"));
  assert.throws(() => checkAttestationPolicy(reveal, expected(reveal), reveal.timestamp + 300_001), rejects("proof_expired"));
});
test("selectors and signed comparison thresholds must match the reviewed claims", () => {
  const changed = expected(predicates, true);
  changed.claims = [{ ...changed.claims[0]! }, { ...changed.claims[1]!, value: "5000" }];
  assert.throws(() => checkAttestationPolicy(predicates, changed, predicates.timestamp), rejects("proof_conditions_mismatch"));
  const selector = expected(reveal);
  selector.claims = [{ ...selector.claims[0]!, path: "$.userId" }, selector.claims[1]!];
  assert.throws(() => checkAttestationPolicy(reveal, selector, reveal.timestamp), rejects("proof_selectors_mismatch"));
});
test("extra data, predicate plaintext and structured whole-body fallback are rejected", () => {
  for (const data of [
    '{"title":"delectus aut autem","taskId":"1","userId":"1"}',
    JSON.stringify({ title: '{"private":"unrelated-data"}', taskId: "1" }),
  ]) assert.throws(() => checkAttestationPolicy({ ...reveal, data }, expected(reveal), reveal.timestamp), rejects("proof_disclosure_mismatch"));
  assert.throws(() => checkAttestationPolicy({ ...predicates, data: '{"title":"private-title"}' }, expected(predicates, true), predicates.timestamp), rejects("proof_disclosure_mismatch"));
});
test("signed private headers and request bodies are rejected before receipt export", () => {
  assert.throws(() => checkAttestationPolicy({ ...reveal, request: { ...reveal.request, header: '{"Authorization":"private-value"}' } },
    expected(reveal), reveal.timestamp), rejects("proof_source_mismatch"));
  assert.throws(() => checkAttestationPolicy({ ...reveal, request: { ...reveal.request, body: "private-value" } },
    expected(reveal), reveal.timestamp), rejects("proof_source_mismatch"));
});

test("real source-screened proof binds the prepared request without rewriting signed metadata", async () => {
  const evidence = JSON.parse(readFileSync(new URL("../../docs/evidence/primus-source-policy.json", import.meta.url), "utf8"));
  const proof = evidence.proof;
  const policy = expected(proof);
  const prepared = await new SourcePolicy({ resolve: async () => ({
    addresses: [{ address: "8.8.8.8", family: 4, ttl: 30 }], dnssec: "insecure",
  }) }).prepare(verifyRequestSchema.parse({ targetUrl: policy.sourceUrl, recipient: policy.recipient, claims: policy.claims }));
  assert.equal(evidence.sourceValidation.policyVersion, sourcePolicyVersion);
  assert.equal(evidence.sourceValidation.requestHash, prepared.requestHash);
  policy.context = { ...policy.context, requestHash: prepared.requestHash, sourcePolicyVersion };
  assert.equal(await verifySdkSignature(proof), true);
  assert.equal(proof.request.header, "");
  assert.deepEqual(prepared.headers, { accept: "application/json", "accept-encoding": "identity" });
  const result = checkAttestationPolicy(proof, policy, proof.timestamp + 1000);
  assert.deepEqual(result.claims, [
    { name: "title", operation: "reveal", value: "delectus aut autem" },
    { name: "taskId", operation: "reveal", value: "1" },
  ]);
  assert.throws(() => checkAttestationPolicy(proof,
    { ...policy, context: { ...policy.context, requestHash: "0".repeat(64) } }, proof.timestamp), rejects("proof_context_mismatch"));
  assert.equal(evidence.verification.network, "eip155:8453");
  assert.equal(evidence.verification.blockNumber, "73340083");
  assert.equal(evidence.tamperedProofRejected, true);
  assert.equal(evidence.paymentSettlements, 0);
  assert.equal(evidence.buyerTransactions, 0);
  assert.equal(evidence.response.status, 200);
  assert.equal(evidence.response.contentType, "application/json");
  assert.equal(evidence.response.bodyBytes, 83);
});
