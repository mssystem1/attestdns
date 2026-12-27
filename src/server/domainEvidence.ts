import { domainProofRequest, dnsRecordTypes } from "../shared/domainProof.js";
import { prepareProofSource, type PublicProofEngine, type PublicProofExecution, type VerifiedPublicProof } from "./publicProofEngine.js";
import type { SourcePolicy } from "./sourcePolicy.js";

export type VerifyDomain = (hostname: string, recipient: string,
  execution: Omit<PublicProofExecution, "expectedRequestHash">) => Promise<VerifiedPublicProof[]>;

export function createDomainVerifier(engine: PublicProofEngine, policy: SourcePolicy): VerifyDomain {
  return async (hostname, recipient, execution) => {
    const results: VerifiedPublicProof[] = [];
    for (const recordType of dnsRecordTypes) {
      const request = domainProofRequest(hostname, recordType, recipient);
      const signal = execution.signal;
      const source = execution.waitForCapacity && signal
        ? await prepareProofSource(policy, request, signal, execution.verifiedOwner, () => execution.onStage?.("waiting_for_capacity", signal))
        : await policy.prepare(request, signal, { verifiedOwner: execution.verifiedOwner });
      results.push(await engine.execute(request, { ...execution, expectedRequestHash: source.requestHash }));
    }
    return results;
  };
}
