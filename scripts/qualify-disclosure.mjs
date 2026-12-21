import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadProductEnvironment, readPrimusCredentials } from "../dist/server/config.js";
import { readVerifierConfiguration } from "../dist/server/verifierConfig.js";
import { SourcePolicy, SourcePolicyError } from "../dist/server/sourcePolicy.js";
import { createPublicProofEngine } from "../dist/server/publicProofEngine.js";
import { ProofExecutionError } from "../dist/server/publicProofProtocol.js";
import { verifyRequestSchema } from "../dist/shared/contracts.js";

// Fixed, public SDK test fixtures. They do not select product sources or propose a product use case.
const echo = "https://raw.githack.com/mssystem1/attestdns/main/fixtures/public-source.json";
const numeric = "https://api.restful-api.dev/objects/7";
const todo = "https://jsonplaceholder.typicode.com/todos/1";
const scenarios = {
  mixed: { source: todo, claims: [
    { name: "title", path: "$.title", operation: "reveal" }, { name: "taskId", path: "$.id", operation: "gte", value: "1" },
  ], values: { title: "delectus aut autem" } },
  "decimal-string": { source: echo, claims: [
    { name: "amount", path: "$.amount", operation: "gte", value: "4999.99" },
    { name: "status", path: "$.status", operation: "equals", value: "READY" },
  ], values: {} },
  "decimal-number": { source: numeric, claims: [
    { name: "number", path: "$.data.price", operation: "reveal" },
    { name: "minimum", path: "$.data.price", operation: "gte", value: "1849.98" },
  ], values: { number: "1849.99" } },
  "false-decimal": { source: echo, claims: [
    { name: "amount", path: "$.amount", operation: "gte", value: "5000.000001" },
  ], rejection: ["proof_claim_unsatisfied"] },
  "false-number": { source: numeric, claims: [
    { name: "number", path: "$.data.price", operation: "gte", value: "1849.990001" },
  ], rejection: ["proof_claim_unsatisfied"] },
  missing: { source: todo, claims: [{ name: "missing", path: "$.missingField", operation: "reveal" }],
    rejection: ["proof_field_missing", "proof_claim_unsatisfied"] },
  "type-mismatch": { source: echo, claims: [
    { name: "status", path: "$.status", operation: "gte", value: "1" },
  ], rejection: ["proof_source_parse_failed", "proof_claim_unsatisfied"] },
};
const scenario = process.argv[2] ?? "mixed";
if (!Object.hasOwn(scenarios, scenario)) { console.error("Choose a documented disclosure fixture."); process.exit(1); }
const selected = scenarios[scenario];
const jobId = "att_" + randomBytes(16).toString("hex");
const folder = fileURLToPath(new URL("../.pulse/qualification/", import.meta.url));
try {
  const request = verifyRequestSchema.parse({ targetUrl: selected.source, recipient: "0x1111111111111111111111111111111111111111", claims: selected.claims });
  const environment = loadProductEnvironment();
  const credentials = readPrimusCredentials(environment);
  if (!credentials) throw new ProofExecutionError("proof_provider_unavailable");
  const sourcePolicy = new SourcePolicy();
  const prepared = await sourcePolicy.prepare(request);
  const engine = createPublicProofEngine({ credentials, sourcePolicy, ecdsaCipher: process.argv.includes("--ecdsa"),
    verifiers: readVerifierConfiguration({ ...environment, ATTESTDNS_VERIFIER_NETWORKS: "base" }) });
  let result;
  try {
    result = await engine.execute(request, { jobId, expectedRequestHash: prepared.requestHash,
      onStage: stage => console.info(JSON.stringify({ scenario, stage, jobId })) });
  } catch (error) {
    if (!selected.rejection || !(error instanceof ProofExecutionError) || !selected.rejection.includes(error.code)) throw error;
    const evidence = { scenario, source: selected.source, request, jobId, status: "expected_rejection", code: error.code,
      attestationReturned: false, paymentSettlements: 0, buyerTransactions: 0 };
    await mkdir(folder, { recursive: true });
    await writeFile(folder + jobId + ".disclosure-" + scenario + ".json", JSON.stringify(evidence, null, 2), { mode: 0o600 });
    console.info(JSON.stringify({ scenario, status: "expected_rejection", code: error.code, jobId, attestationReturned: false, paymentSettlements: 0, buyerTransactions: 0 }));
    process.exit(0);
  }
  if (selected.rejection) throw new Error("Expected claim rejection was not observed");
  const values = Object.fromEntries(result.claims.filter(claim => claim.operation === "reveal").map(claim => [claim.name, claim.value]));
  if (JSON.stringify(values) !== JSON.stringify(selected.values)) throw new Error("Unexpected public fixture values");
  const evidence = { scenario, source: selected.source, request, backend: "wasm", algorithmType: "proxytls", ...result,
    paymentSettlements: 0, buyerTransactions: 0 };
  await mkdir(folder, { recursive: true });
  await writeFile(folder + jobId + ".disclosure-" + scenario + ".json", JSON.stringify(evidence, null, 2), { mode: 0o600 });
  console.info(JSON.stringify({ scenario, status: "disclosure_verified", jobId, verification: result.verification,
    claims: result.claims, response: result.response, paymentSettlements: 0, buyerTransactions: 0 }));
} catch (error) {
  console.error(JSON.stringify({ scenario, status: "qualification_failed", code: error instanceof ProofExecutionError || error instanceof SourcePolicyError
    ? error.code : "fixture_check_failed" }));
  process.exitCode = 1;
}
