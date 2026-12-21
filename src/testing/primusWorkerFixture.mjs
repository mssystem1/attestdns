import { readFileSync } from "node:fs";
const mode = process.argv[2] ?? "success";
const fixture = JSON.parse(readFileSync(new URL("../../docs/evidence/primus-source-policy.json", import.meta.url), "utf8"));
setInterval(() => {}, 1000); // Parent must stop the process, including on a successful response.
process.once("message", () => {
  if (mode === "early_exit") process.exit(0);
  if (mode === "disconnect") { process.disconnect(); return; }
  process.send({ kind: "stage", stage: "initializing" });
  if (mode === "approval") {
    process.send({ kind: "source_request" });
    process.once("message", approved => {
      const source = approved.source;
      process.send({ kind: "proof", proof: fixture.proof, response: fixture.response, sdkSignatureValid: true,
        sourceValidation: { policyVersion: source.policyVersion, requestHash: source.requestHash, dnssec: source.dnssec,
          validatedAt: source.validatedAt, destinationExpiresAt: source.destinationExpiresAt,
          addressFamilies: [...new Set(source.addresses.map(address => address.family))].sort() } });
    });
    return;
  }
  if (mode === "hang") return;
  if (mode === "malformed") process.send({ kind: "proof", proof: { private: "fixture-private-diagnostic" } });
  else if (mode === "huge") process.send({ kind: "failure", code: "x".repeat(140_000) });
  else if (mode === "unsafe_code") process.send({ kind: "failure", code: "fixture-private-diagnostic" });
  else if (mode === "flood") for (let i = 0; i < 20; i++) process.send({ kind: "stage", stage: "initializing" });
  else if (mode === "source_failure") process.send({ kind: "source_failure", code: "source_domain_blocked", status: 422 });
  else process.send({ kind: "proof", proof: fixture.proof, response: fixture.response,
    sourceValidation: fixture.sourceValidation, sdkSignatureValid: true });
});
