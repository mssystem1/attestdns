import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadProductEnvironment, readPrimusCredentials } from "../dist/server/config.js";
import { readVerifierConfiguration } from "../dist/server/verifierConfig.js";
import { SourcePolicy, SourcePolicyError } from "../dist/server/sourcePolicy.js";
import { createPublicProofEngine } from "../dist/server/publicProofEngine.js";
import { ProofExecutionError } from "../dist/server/publicProofProtocol.js";
import { verifyThroughPrimusContract, VerifierError } from "../dist/server/primusVerifier.js";
import { verifyRequestSchema } from "../dist/shared/contracts.js";

// Operator qualification of the reusable API service, with fixed public data and no buyer payment.
const request = verifyRequestSchema.parse({ targetUrl: "https://jsonplaceholder.typicode.com/todos/1",
  recipient: "0x1111111111111111111111111111111111111111",
  claims: [{ name: "title", path: "$.title", operation: "reveal" }, { name: "taskId", path: "$.id", operation: "reveal" }],
});
try {
  const environment = loadProductEnvironment();
  const credentials = readPrimusCredentials(environment);
  if (!credentials) throw new ProofExecutionError("proof_provider_unavailable");
  const verifiers = readVerifierConfiguration({ ...environment, ATTESTDNS_VERIFIER_NETWORKS: "base" });
  const sourcePolicy = new SourcePolicy();
  const prepared = await sourcePolicy.prepare(request);
  const jobId = "att_" + randomBytes(16).toString("hex");
  const engine = createPublicProofEngine({ credentials, verifiers, sourcePolicy });
  const result = await engine.execute(request, { jobId, expectedRequestHash: prepared.requestHash,
    onStage: stage => console.info(JSON.stringify({ stage, jobId })),
  });
  if (JSON.stringify(result.claims) !== JSON.stringify([
    { name: "title", operation: "reveal", value: "delectus aut autem" }, { name: "taskId", operation: "reveal", value: "1" },
  ])) throw new ProofExecutionError("proof_invalid");
  let tamperedProofRejected = false;
  try { await verifyThroughPrimusContract(verifiers[0], { ...result.proof, data: result.proof.data + " " }); }
  catch (error) { tamperedProofRejected = error instanceof VerifierError && error.code === "verifier_proof_rejected"; }
  if (!tamperedProofRejected) throw new ProofExecutionError("proof_verification_failed");
  const folder = fileURLToPath(new URL("../.pulse/qualification/", import.meta.url));
  await mkdir(folder, { recursive: true });
  const record = { scenario: "public_api_service", source: request.targetUrl, backend: "wasm", algorithmType: "proxytls",
    ...result, tamperedProofRejected, paymentSettlements: 0, buyerTransactions: 0 };
  const artifact = folder + jobId + ".service.json";
  await writeFile(artifact, JSON.stringify(record, null, 2), { mode: 0o600 });
  console.info(JSON.stringify({ status: "public_service_verified", jobId, verification: result.verification,
    sdkSignatureValid: true, tamperedProofRejected, response: result.response,
    elapsedMs: result.completedAt - result.startedAt, artifact: ".pulse/qualification/" + jobId + ".service.json",
    paymentSettlements: 0, buyerTransactions: 0 }));
} catch (error) {
  console.error(JSON.stringify({ status: "public_service_failed", code: error instanceof ProofExecutionError || error instanceof SourcePolicyError || error instanceof VerifierError
    ? error.code : "qualification_failed" }));
  process.exitCode = 1;
}
