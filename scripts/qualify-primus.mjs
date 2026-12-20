import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { attestationSchema, verifyThroughPrimusContract } from "../dist/server/primusVerifier.js";
import { loadProductEnvironment, readPrimusCredentials } from "../dist/server/config.js";
import { readVerifierConfiguration } from "../dist/server/verifierConfig.js";

// Operator-only SDK qualification against this repository's public test record.
// This command is never mounted as a caller-supplied URL API or used to bypass a live transport gate.
const source = "https://raw.githubusercontent.com/mssystem1/attestdns/main/fixtures/public-source.json";
const recipient = "0x1111111111111111111111111111111111111111";
const scenario = process.argv.includes("--predicates") ? "predicates" : "reveal";
const nonceArg = process.argv.find(value => value.startsWith("--nonce="));
const nonce = nonceArg?.slice(8) ?? randomBytes(16).toString("hex");
if (!/^[a-f0-9]{32}$/.test(nonce)) throw new Error("Invalid qualification nonce");
const selectors = [
  { keyName: "status", parseType: "json", parsePath: "$.status" },
  { keyName: "amount", parseType: "json", parsePath: "$.amount" },
];

if (process.argv.includes("--worker")) {
  let sdk;
  let stage = "configuration";
  let outcome;
  try {
    const credentials = readPrimusCredentials(loadProductEnvironment());
    if (!credentials) throw Object.assign(new Error(), { code: "credentials_missing" });
    stage = "initialization";
    process.send?.({ kind: "stage", stage });
    const { PrimusCoreTLS } = await import("@primuslabs/zktls-core-sdk");
    sdk = new PrimusCoreTLS();
    if (await sdk.init(credentials.appId, credentials.appSecret, { backend: "wasm", concurrency: 1, logLevel: "error" }) === false) {
      throw Object.assign(new Error(), { code: "init_rejected" });
    }
    const request = sdk.generateRequestParams({ url: source, method: "GET", header: {}, body: "" }, selectors, recipient);
    request.setAttMode({ algorithmType: "proxytls" });
    request.setAdditionParams(JSON.stringify({ attestdnsQualification: nonce }));
    if (process.argv.includes("--ecdsa")) request.setSslCipher("ECDHE-ECDSA-AES128-GCM-SHA256");
    if (scenario === "predicates") request.setAttConditions([[
      { field: "status", op: "STREQ", value: "READY" },
      { field: "amount", op: ">=", value: "5000" },
    ]]);
    stage = "attestation";
    process.send?.({ kind: "stage", stage });
    const issued = await sdk.startAttestation(request, { timeout: 90_000, proveLargeData: false, offlineTimeout: 60_000 });
    stage = "schema";
    const proof = attestationSchema.parse(issued);
    stage = "signature";
    if (!sdk.verifyAttestation(proof)) throw Object.assign(new Error(), { code: "signature_invalid" });
    const candidateFolder = fileURLToPath(new URL("../.pulse/qualification/", import.meta.url));
    await mkdir(candidateFolder, { recursive: true });
    await writeFile(path.join(candidateFolder, nonce + ".candidate.json"),
      JSON.stringify({ scenario, source, sdkSignatureValid: true, proof }, null, 2), { mode: 0o600 });
    outcome = { kind: "proof", proof };
  } catch (error) {
    const rawCode = error?.code;
    const code = typeof rawCode === "string" && /^(?:-?\d{4,8}|credentials_missing|init_rejected|signature_invalid|timeout)$/.test(rawCode) ? rawCode : "qualification_failed";
    outcome = { kind: "failure", stage, code };
  } finally {
    try { await sdk?.close(); } catch { /* The parent also terminates the isolated process. */ }
  }
  process.send?.(outcome, () => process.exit(outcome.kind === "proof" ? 0 : 1));
} else {
  const startedAt = Date.now();
  const args = ["--worker", "--nonce=" + nonce];
  if (scenario === "predicates") args.push("--predicates");
  if (process.argv.includes("--ecdsa")) args.push("--ecdsa");
  const child = fork(fileURLToPath(import.meta.url), args, {
    stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
    execArgv: ["--max-old-space-size=256"],
  });
  try {
    const proof = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => { child.kill(); reject(new Error("qualification_deadline")); }, 125_000);
      function finish(error, value) {
        clearTimeout(deadline);
        if (error) reject(error); else resolve(value);
      }
      child.on("error", () => finish(new Error("qualification_process_failed")));
      child.on("exit", code => { if (code !== 0) finish(new Error("qualification_process_exit")); });
      child.on("message", message => {
        if (message?.kind === "stage" && ["initialization", "attestation"].includes(message.stage)) {
          console.info(JSON.stringify({ stage: message.stage, scenario }));
        } else if (message?.kind === "failure") {
          finish(new Error("Primus " + message.stage + " failed with code " + message.code));
        } else if (message?.kind === "proof") {
          try { finish(undefined, attestationSchema.parse(message.proof)); }
          catch { finish(new Error("qualification_artifact_invalid")); }
        }
      });
    });
    if (proof.recipient.toLowerCase() !== recipient || proof.request.url !== source || proof.request.method !== "GET" ||
      !["", "{}"].includes(proof.request.header) || proof.request.body !== "" ||
      proof.reponseResolve.length !== selectors.length || !proof.reponseResolve.every((item, index) =>
        item.keyName === selectors[index].keyName && item.parseType === selectors[index].parseType && item.parsePath === selectors[index].parsePath
      )) throw new Error("qualification_source_mismatch");
    const context = JSON.parse(proof.additionParams);
    if (context.attestdnsQualification !== nonce || context.algorithmType !== "proxytls" ||
      Object.keys(context).some(key => !["attestdnsQualification", "algorithmType"].includes(key))) throw new Error("qualification_context_mismatch");
    const timeMs = proof.timestamp >= 1e12 ? proof.timestamp : proof.timestamp * 1000;
    if (timeMs < startedAt - 60_000 || timeMs > Date.now() + 60_000) throw new Error("qualification_timestamp_invalid");
    const data = JSON.parse(proof.data);
    if (!data || typeof data !== "object" || Array.isArray(data) ||
      Object.keys(data).sort().join(",") !== "amount,status" ||
      JSON.stringify(proof).includes("PUBLIC_CONTROL_VALUE_MUST_NOT_APPEAR_IN_PROOF")) throw new Error("qualification_disclosure_mismatch");
    if (scenario === "reveal" && (data.status !== "READY" || data.amount !== "5000.00")) throw new Error("qualification_data_mismatch");
    if (scenario === "predicates" && ![data.status, data.amount].every(value => value === true || value === "true")) {
      throw new Error("qualification_predicate_result_unsupported");
    }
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
    await writeFile(artifact, JSON.stringify({ scenario, source, sdkSignatureValid: true, verification, tamperedProofRejected, proof }, null, 2), { mode: 0o600 });
    console.info(JSON.stringify({ status: "public_fixture_verified", scenario, sdkSignatureValid: true,
      verification, tamperedProofRejected, artifact: path.relative(process.cwd(), artifact), transportPolicyQualification: "pending" }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "qualification_failed");
    process.exitCode = 1;
  } finally {
    child.kill();
  }
}
