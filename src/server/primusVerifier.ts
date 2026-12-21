import { BaseError, ContractFunctionRevertedError, createPublicClient, http, type Address, type Hex, type PublicClient, type HttpTransport } from "viem";
import { z } from "zod";
import { walletAddressSchema } from "../shared/contracts.js";
import type { VerifierConfiguration } from "./verifierConfig.js";

const signatureSchema = z.string().regex(/^0x[0-9a-fA-F]{130}$/);
export const attestationSchema = z.object({
  recipient: walletAddressSchema,
  request: z.object({
    url: z.string().min(1).max(2048), header: z.string().max(16_384),
    method: z.enum(["GET", "POST"]), body: z.string().max(16_384),
  }).strict(),
  reponseResolve: z.array(z.object({
    keyName: z.string().min(1).max(64), parseType: z.string().max(32), parsePath: z.string().max(512),
  }).strict()).min(1).max(16),
  data: z.string().min(1).max(16_384),
  attConditions: z.string().max(16_384),
  timestamp: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  additionParams: z.string().max(4096),
  attestors: z.array(z.object({ attestorAddr: walletAddressSchema, url: z.string().max(2048) }).strict()).min(1).max(8),
  signatures: z.array(signatureSchema).min(1).max(8),
}).strict().refine(proof => proof.attestors.length === proof.signatures.length, "Attestor and signature counts must match");
export type PrimusAttestation = z.infer<typeof attestationSchema>;

// Matches PULSE packages/contracts/contracts/IPrimusZKTLS.sol and the Primus enterprise ABI.
export const primusVerifierAbi = [{
  type: "function", name: "verifyAttestation", stateMutability: "view", outputs: [],
  inputs: [{ name: "attestation", type: "tuple", components: [
    { name: "recipient", type: "address" },
    { name: "request", type: "tuple", components: [
      { name: "url", type: "string" }, { name: "header", type: "string" },
      { name: "method", type: "string" }, { name: "body", type: "string" },
    ] },
    { name: "reponseResolve", type: "tuple[]", components: [
      { name: "keyName", type: "string" }, { name: "parseType", type: "string" }, { name: "parsePath", type: "string" },
    ] },
    { name: "data", type: "string" }, { name: "attConditions", type: "string" },
    { name: "timestamp", type: "uint64" }, { name: "additionParams", type: "string" },
    { name: "attestors", type: "tuple[]", components: [
      { name: "attestorAddr", type: "address" }, { name: "url", type: "string" },
    ] },
    { name: "signatures", type: "bytes[]" },
  ] }],
}] as const;

export class VerifierError extends Error {
  constructor(readonly code: "verifier_rpc_unavailable" | "verifier_wrong_chain" | "verifier_code_missing" | "verifier_proof_rejected" | "verifier_cancelled") {
    super(code);
  }
}

/** Validate an RPC before using it. Each fallback is checked independently and never changes the expected chain. */
export async function connectVerifier(configuration: VerifierConfiguration, signal?: AbortSignal): Promise<{ client: PublicClient<HttpTransport>; configuration: VerifierConfiguration }> {
  let failure: VerifierError = new VerifierError("verifier_rpc_unavailable");
  for (const url of configuration.rpcUrls) {
    if (signal?.aborted) throw new VerifierError("verifier_cancelled");
    const client = createPublicClient({ transport: http(url, { timeout: 8_000, retryCount: 0, fetchOptions: { signal } }) });
    try {
      if (await client.getChainId() !== configuration.chainId) {
        failure = new VerifierError("verifier_wrong_chain");
        continue;
      }
      const code = await client.getCode({ address: configuration.address });
      if (!code || code === "0x") {
        failure = new VerifierError("verifier_code_missing");
        continue;
      }
      return { client, configuration };
    } catch { if (signal?.aborted) throw new VerifierError("verifier_cancelled"); /* Keep provider diagnostics private. */ }
  }
  throw failure;
}

/** Read call only. Caller must decide whether disclosing these selected proof fields to its RPC is permitted. */
export async function verifyThroughPrimusContract(configuration: VerifierConfiguration, artifact: unknown, signal?: AbortSignal) {
  const proof = attestationSchema.parse(artifact);
  let failure = new VerifierError("verifier_rpc_unavailable");
  for (const url of configuration.rpcUrls) {
    if (signal?.aborted) throw new VerifierError("verifier_cancelled");
    try {
      // A provider can pass chain/code checks and still fail the larger verifier call.
      // Recheck every fallback and pin its own block before accepting its answer.
      const { client } = await connectVerifier({ ...configuration, rpcUrls: [url] }, signal);
      const blockNumber = await client.getBlockNumber();
      await client.readContract({ address: configuration.address, abi: primusVerifierAbi, functionName: "verifyAttestation",
        blockNumber, args: [{
          ...proof, recipient: proof.recipient as Address, timestamp: BigInt(proof.timestamp),
          attestors: proof.attestors.map(attestor => ({ ...attestor, attestorAddr: attestor.attestorAddr as Address })),
          signatures: proof.signatures as Hex[],
        }],
      });
      return { network: configuration.caip2, verifier: configuration.address, blockNumber: blockNumber.toString(), valid: true };
    } catch (error) {
      if (signal?.aborted) throw new VerifierError("verifier_cancelled");
      const reverted = error instanceof BaseError && error.walk(cause => cause instanceof ContractFunctionRevertedError);
      // A verifier rejection is final; only provider failures permit another RPC.
      if (reverted instanceof ContractFunctionRevertedError) throw new VerifierError("verifier_proof_rejected");
      failure = error instanceof VerifierError ? error : new VerifierError("verifier_rpc_unavailable");
    }
  }
  throw failure;
}
