import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { attestationSchema, verifyThroughPrimusContract } from "../dist/server/primusVerifier.js";
import { loadProductEnvironment, readPrimusCredentials } from "../dist/server/config.js";
import { readVerifierConfiguration } from "../dist/server/verifierConfig.js";
import { HttpResponseGuard, sdkResponseChunk, defaultHttpResponseLimits } from "../dist/server/httpResponseGuard.js";
import { SourcePolicy, SourcePolicyError } from "../dist/server/sourcePolicy.js";
import { verifyRequestSchema } from "../dist/shared/contracts.js";

// Operator-only SDK qualification against a fixed public JSON test record.
// Runs the application source policy and standard SDK together; it is not a paid HTTP endpoint.
const source = "https://jsonplaceholder.typicode.com/todos/1";
const recipient = "0x1111111111111111111111111111111111111111";
const falsePredicates = process.argv.includes("--false-predicates");
const scenario = process.argv.includes("--predicates") || falsePredicates ? "predicates" : "reveal";
class ExpectedPredicateRejection extends Error {}
const algorithmType = "proxytls";
const backend = "wasm";
const nonceArg = process.argv.find(value => value.startsWith("--nonce="));
const nonce = nonceArg?.slice(8) ?? randomBytes(16).toString("hex");
if (!/^[a-f0-9]{32}$/.test(nonce)) throw new Error("Invalid qualification nonce");
const selectors = [
  { keyName: "title", parseType: "json", parsePath: "$.title" },
  { keyName: "taskId", parseType: "json", parsePath: "$.id" },
];
const comparisons = [
  { field: "title", op: "STREQ", value: falsePredicates ? "does-not-match-the-test-record" : "delectus aut autem" },
  { field: "taskId", op: ">=", value: falsePredicates ? "2" : "1" },
];
const sourceRequest = verifyRequestSchema.parse({
  targetUrl: source, recipient,
  claims: selectors.map((selector, index) => ({ name: selector.keyName, path: selector.parsePath,
    operation: scenario === "reveal" ? "reveal" : index === 0 ? "equals" : "gte",
    ...(scenario === "reveal" ? {} : { value: comparisons[index].value }),
  })),
});

if (process.argv.includes("--worker")) {
  let sdk;
  let stage = "configuration";
  let outcome;
  const responseGuard = new HttpResponseGuard();
  let responseFailure;
  try {
    const credentials = readPrimusCredentials(loadProductEnvironment());
    if (!credentials) throw Object.assign(new Error(), { code: "credentials_missing" });
    stage = "initialization";
    process.send?.({ kind: "stage", stage });
    const { PrimusCoreTLS } = await import("@primuslabs/zktls-core-sdk");
    sdk = new PrimusCoreTLS();
    if (await sdk.init(credentials.appId, credentials.appSecret, { backend, concurrency: 1, logLevel: "error" }) === false) {
      throw Object.assign(new Error(), { code: "init_rejected" });
    }
    stage = "source_validation";
    process.send?.({ kind: "stage", stage });
    // Revalidate after initialization, immediately before handing the source to Primus.
    const prepared = await new SourcePolicy().prepare(sourceRequest);
    if (prepared.destinationExpiresAt <= Date.now()) throw new SourcePolicyError("source_dns_failed", 502);
    const sourceValidation = { policyVersion: prepared.policyVersion, requestHash: prepared.requestHash,
      dnssec: prepared.dnssec, validatedAt: prepared.validatedAt, destinationExpiresAt: prepared.destinationExpiresAt,
      addressFamilies: [...new Set(prepared.addresses.map(address => address.family))].sort(),
    };
    const request = sdk.generateRequestParams({ url: prepared.url, method: prepared.method,
      header: { ...prepared.headers }, body: prepared.body }, selectors, recipient);
    request.setAttMode({ algorithmType });
    request.setAdditionParams(JSON.stringify({ attestdnsQualification: nonce,
      requestHash: prepared.requestHash, sourcePolicyVersion: prepared.policyVersion }));
    if (process.argv.includes("--ecdsa")) request.setSslCipher("ECDHE-ECDSA-AES128-GCM-SHA256");
    if (scenario === "predicates") request.setAttConditions([comparisons]);
    stage = "attestation";
    process.send?.({ kind: "stage", stage });
    const issued = await sdk.startAttestation(request, {
      timeout: 90_000, proveLargeData: false, offlineTimeout: 60_000,
      stream: true, abortOnProgressError: true,
      onProgress(event) {
        if (event.type !== "stream-data") return;
        try { responseGuard.push(sdkResponseChunk(event.data)); }
        catch (error) {
          responseFailure = error;
          // Rejecting a progress callback alone need not stop the native/WASM algorithm.
          // End this isolated process as well; the parent also kills it on failure.
          process.send?.({ kind: "failure", stage: "source_response", code: error instanceof SourcePolicyError ? error.code : "qualification_failed" }, () => process.exit(1));
          throw error;
        }
      },
    });
    if (responseFailure) throw responseFailure;
    stage = "source_response";
    const response = responseGuard.finish();
    stage = "schema";
    const proof = attestationSchema.parse(issued);
    stage = "signature";
    if (!sdk.verifyAttestation(proof)) throw Object.assign(new Error(), { code: "signature_invalid" });
    const candidateFolder = fileURLToPath(new URL("../.pulse/qualification/", import.meta.url));
    await mkdir(candidateFolder, { recursive: true });
    await writeFile(path.join(candidateFolder, nonce + ".candidate.json"),
      JSON.stringify({ scenario, source, backend, algorithmType, sdkSignatureValid: true, sourceValidation, response, proof }, null, 2), { mode: 0o600 });
    outcome = { kind: "proof", response, sourceValidation, proof };
  } catch (error) {
    const rawCode = error?.code;
    const code = error instanceof SourcePolicyError ? error.code :
      typeof rawCode === "string" && /^(?:-?\d{4,8}|credentials_missing|init_rejected|signature_invalid|timeout)$/.test(rawCode) ? rawCode : "qualification_failed";
    outcome = { kind: "failure", stage, code };
  } finally {
    try { await sdk?.close(); } catch { /* The parent also terminates the isolated process. */ }
  }
  process.send?.(outcome, () => process.exit(outcome.kind === "proof" ? 0 : 1));
} else {
  const startedAt = Date.now();
  const args = ["--worker", "--nonce=" + nonce];
  if (scenario === "predicates") args.push("--predicates");
  if (falsePredicates) args.push("--false-predicates");
  if (process.argv.includes("--ecdsa")) args.push("--ecdsa");
  let child;
  try {
    // Reject invalid sources before SDK initialization or any proof/payment work.
    console.info(JSON.stringify({ stage: "source_preflight", scenario }));
    const prepared = await new SourcePolicy().prepare(sourceRequest);
    child = fork(fileURLToPath(import.meta.url), args, {
      stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
      execArgv: ["--max-old-space-size=256"],
    });
    const { proof, response, sourceValidation } = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => { child.kill(); reject(new Error("qualification_deadline")); }, 125_000);
      function finish(error, value) {
        clearTimeout(deadline);
        if (error) reject(error); else resolve(value);
      }
      child.on("error", () => finish(new Error("qualification_process_failed")));
      child.on("exit", code => { if (code !== 0) finish(new Error("qualification_process_exit")); });
      child.on("message", message => {
        if (message?.kind === "stage" && ["initialization", "source_validation", "attestation"].includes(message.stage)) {
          console.info(JSON.stringify({ stage: message.stage, scenario }));
        } else if (message?.kind === "failure") {
          if (falsePredicates && message.stage === "attestation" && message.code === "00104") {
            finish(new ExpectedPredicateRejection());
          } else finish(new Error("Primus " + message.stage + " failed with code " + message.code));
        } else if (message?.kind === "proof") {
          try {
            const response = message.response;
            if (!response || response.status !== 200 ||
              !/^application\/(?:json|[a-z0-9!#$&^_.+-]+\+json)$/.test(response.contentType) ||
              !Number.isSafeInteger(response.wireBytes) || response.wireBytes < 1 || response.wireBytes > defaultHttpResponseLimits.maxWireBytes ||
              !Number.isSafeInteger(response.bodyBytes) || response.bodyBytes < 1 || response.bodyBytes > defaultHttpResponseLimits.maxBodyBytes) {
              throw new Error("qualification_response_invalid");
            }
            const sourceValidation = message.sourceValidation;
            if (!sourceValidation || sourceValidation.policyVersion !== prepared.policyVersion ||
              sourceValidation.requestHash !== prepared.requestHash ||
              !Number.isSafeInteger(sourceValidation.validatedAt) || sourceValidation.validatedAt < startedAt ||
              sourceValidation.validatedAt > Date.now() ||
              !Number.isSafeInteger(sourceValidation.destinationExpiresAt) || sourceValidation.destinationExpiresAt <= sourceValidation.validatedAt) {
              throw new Error("qualification_source_validation_invalid");
            }
            finish(undefined, { proof: attestationSchema.parse(message.proof), response, sourceValidation });
          }
          catch { finish(new Error("qualification_artifact_invalid")); }
        }
      });
    });
    if (falsePredicates) throw new Error("qualification_expected_rejection_missing");
    // The pinned SDK emits an empty signed header field even for supplied public headers.
    // Preserve that original representation; the prepared input is bound by its context hash.
    if (proof.recipient.toLowerCase() !== recipient || proof.request.url !== prepared.url || proof.request.method !== prepared.method ||
      proof.request.header !== "" || proof.request.body !== prepared.body ||
      proof.reponseResolve.length !== selectors.length || !proof.reponseResolve.every((item, index) =>
        item.keyName === selectors[index].keyName && item.parseType === "" && item.parsePath === selectors[index].parsePath
      )) throw new Error("qualification_source_mismatch");
    const context = JSON.parse(proof.additionParams);
    if (context.attestdnsQualification !== nonce || context.algorithmType !== algorithmType ||
      context.requestHash !== prepared.requestHash || context.sourcePolicyVersion !== prepared.policyVersion ||
      Object.keys(context).some(key => !["attestdnsQualification", "algorithmType", "requestHash", "sourcePolicyVersion"].includes(key))) throw new Error("qualification_context_mismatch");
    const timeMs = proof.timestamp >= 1e12 ? proof.timestamp : proof.timestamp * 1000;
    if (timeMs < startedAt - 60_000 || timeMs > Date.now() + 60_000) throw new Error("qualification_timestamp_invalid");
    const data = JSON.parse(proof.data);
    if (!data || typeof data !== "object" || Array.isArray(data) ||
      Object.keys(data).sort().join(",") !== (scenario === "reveal" ? "taskId,title" : "")) throw new Error("qualification_disclosure_mismatch");
    if (scenario === "reveal" && (data.title !== "delectus aut autem" || String(data.taskId) !== "1")) throw new Error("qualification_data_mismatch");
    const conditions = JSON.parse(proof.attConditions);
    if (!Array.isArray(conditions) || conditions.length !== selectors.length || !conditions.every((condition, index) => {
      const comparison = comparisons[index];
      return condition.field === selectors[index].parsePath && condition.reveal_id === selectors[index].keyName &&
        condition.op === (scenario === "reveal" ? "REVEAL_STRING" : comparison.op) &&
        (scenario === "reveal" ? condition.value === undefined || condition.value === "" : String(condition.value) === comparison.value) &&
        Object.keys(condition).every(key => ["field", "reveal_id", "op", "value"].includes(key));
    })) throw new Error("qualification_conditions_mismatch");
    const environment = loadProductEnvironment();
    const [verifier] = readVerifierConfiguration({ ...environment, ATTESTDNS_VERIFIER_NETWORKS: "base" });
    const verification = await verifyThroughPrimusContract(verifier, proof);
    let tamperedProofRejected = false;
    try { await verifyThroughPrimusContract(verifier, { ...proof, data: proof.data + " " }); }
    catch (error) { tamperedProofRejected = error?.code === "verifier_proof_rejected"; }
    if (!tamperedProofRejected) throw new Error("qualification_negative_control_failed");
    const folder = fileURLToPath(new URL("../.pulse/qualification/", import.meta.url));
    await mkdir(folder, { recursive: true });
    const artifact = path.join(folder, nonce + ".json");
    await writeFile(artifact, JSON.stringify({ scenario, source, backend, algorithmType, sdkSignatureValid: true,
      verification, tamperedProofRejected, sourceValidation, response, proof, paymentSettlements: 0, buyerTransactions: 0 }, null, 2), { mode: 0o600 });
    console.info(JSON.stringify({ status: "public_fixture_verified", scenario, sdkSignatureValid: true,
      backend, algorithmType, verification, tamperedProofRejected, sourceValidation, response,
      artifact: path.relative(process.cwd(), artifact), sourcePolicyQualification: "passed", paymentSettlements: 0, buyerTransactions: 0 }));
  } catch (error) {
    if (error instanceof ExpectedPredicateRejection) {
      console.info(JSON.stringify({ status: "false_predicates_rejected", scenario, code: "00104",
        attestationIssued: false, paymentSettlements: 0 }));
    } else {
      console.error(error instanceof Error ? error.message : "qualification_failed");
      process.exitCode = 1;
    }
  } finally {
    child?.kill();
  }
}
