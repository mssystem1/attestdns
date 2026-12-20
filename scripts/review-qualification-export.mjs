import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attestationSchema } from "../dist/server/primusVerifier.js";
import { verifySdkSignature } from "../dist/server/proofPolicy.js";

const source = fileURLToPath(new URL("../.pulse/qualification/", import.meta.url));
const destination = fileURLToPath(new URL("../qualification-evidence/", import.meta.url));
const names = await readdir(source).catch(error => {
  if (error.code === "ENOENT") return [];
  throw error;
});
await mkdir(destination, { recursive: true });
for (const name of names) {
  if (!/^[a-f0-9]{32}\.json$/.test(name)) continue;
  const raw = await readFile(path.join(source, name), "utf8");
  if ([process.env.PRIMUS_APP_ID_ATTESTDNS, process.env.PRIMUS_APP_SECRET_ATTESTDNS].some(value => value && raw.includes(value))) {
    throw new Error("Credential-bearing artifact export rejected");
  }
  const record = JSON.parse(raw);
  const proof = attestationSchema.parse(record.proof);
  if (proof.request.url !== "https://jsonplaceholder.typicode.com/todos/1" ||
    proof.recipient.toLowerCase() !== "0x1111111111111111111111111111111111111111" ||
    proof.request.header !== "" || proof.request.body !== "" ||
    record.verification?.valid !== true || record.tamperedProofRejected !== true ||
    !await verifySdkSignature(proof)) throw new Error("Public qualification export policy failed");
  await writeFile(path.join(destination, name), raw);
  console.info(JSON.stringify({ publishedPublicArtifact: name, credentialsExported: false }));
}
