import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkAttestationPolicy, verifySdkSignature } from "./proofPolicy.js";

test("original mixed and decimal proofs retain valid signatures and exactly the reviewed disclosure", async () => {
  for (const scenario of ["mixed", "decimal-string", "decimal-number"]) {
    const evidence = JSON.parse(readFileSync(new URL(`../../docs/evidence/disclosure-${scenario}.json`, import.meta.url), "utf8"));
    const result = checkAttestationPolicy(evidence.proof, {
      sourceUrl: evidence.source, method: "GET", recipient: evidence.request.recipient,
      claims: evidence.request.claims, algorithmType: "proxytls", signedHeader: "", signedBody: "",
      context: { attestdnsJob: evidence.jobId, requestHash: evidence.requestHash, sourcePolicyVersion: "attestdns-https-v3" },
      notBeforeMs: evidence.startedAt, maxAgeMs: 180_000,
    }, evidence.completedAt);
    assert.deepEqual(result.claims, evidence.claims);
    assert.equal(await verifySdkSignature(evidence.proof), true);
    assert.equal(JSON.stringify(evidence.proof).includes("PUBLIC_CONTROL_VALUE_MUST_NOT_APPEAR_IN_PROOF"), false);
    assert.equal(evidence.verification.valid, true);
    assert.equal(evidence.paymentSettlements, 0);
    if (scenario === "decimal-string") assert.deepEqual(JSON.parse(evidence.proof.data), {});
  }
});

test("live rejection records contain no successful attestation or charge", () => {
  const expected = { "false-decimal": "proof_claim_unsatisfied", missing: "proof_field_missing", "type-mismatch": "proof_source_parse_failed" };
  for (const [scenario, code] of Object.entries(expected)) {
    const evidence = JSON.parse(readFileSync(new URL(`../../docs/evidence/disclosure-${scenario}.json`, import.meta.url), "utf8"));
    assert.equal(evidence.status, "expected_rejection");
    assert.equal(evidence.code, code);
    assert.equal(evidence.attestationReturned, false);
    assert.equal(evidence.paymentSettlements, 0);
    assert.equal(evidence.buyerTransactions, 0);
  }
});
