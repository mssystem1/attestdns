import { loadProductEnvironment } from "./config.js";
import { connectVerifier, VerifierError } from "./primusVerifier.js";
import { readVerifierConfiguration } from "./verifierConfig.js";

try {
  const configurations = readVerifierConfiguration(loadProductEnvironment());
  if (!configurations.length) console.info(JSON.stringify({ status: "not_configured" }));
  for (const configuration of configurations) {
    try {
      await connectVerifier(configuration);
      console.info(JSON.stringify({ network: configuration.caip2, address: configuration.address,
        rpcChainMatches: true, deployedCodePresent: true, proofAcceptance: "not_checked" }));
    } catch (error) {
      console.info(JSON.stringify({ network: configuration.caip2,
        code: error instanceof VerifierError ? error.code : "verifier_check_failed" }));
      process.exitCode = 1;
    }
  }
} catch {
  console.error("Review the AttestDNS verifier configuration. No proof or transaction was submitted.");
  process.exitCode = 1;
}
