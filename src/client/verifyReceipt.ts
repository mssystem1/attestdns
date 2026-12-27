import { createPublicClient, decodeEventLog, http, parseAbiItem, type Hex } from "viem";
import { base } from "viem/chains";
import { requestedClaims } from "../shared/contracts.js";
import { dnsRecordTypes, domainProofRequest } from "../shared/domainProof.js";
import { checkAttestationPolicy, verifySdkSignature } from "../server/proofPolicy.js";
import { verifyThroughPrimusContract, VerifierError } from "../server/primusVerifier.js";
import { readVerifierConfiguration } from "../server/verifierConfig.js";
import { canonicalSourceUrl } from "../server/sourcePolicy.js";
import { BuyerError, nativeBaseUsdc, sameAddress, type BuyerReceipt, type BuyerReport, type BuyerState } from "./contracts.js";

const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const used = parseAbiItem("event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)");
export const defaultBuyerRpcs = ["https://mainnet.base.org", "https://base-rpc.publicnode.com"] as const;

export async function verifyBuyerPayment(state: BuyerState, receipt: Pick<BuyerReceipt, "payment">, rpcUrls: readonly string[]) {
  const quote = state.quote;
  if (!quote || !state.authorizationNonce) throw new BuyerError("buyer_receipt_invalid");
  for (const url of rpcUrls) {
    const client = createPublicClient({ chain: base, transport: http(url, { timeout: 8000, retryCount: 0 }) });
    try {
      if (await client.getChainId() !== 8453) continue;
      const chainReceipt = await client.getTransactionReceipt({ hash: receipt.payment.transaction as Hex });
      if (chainReceipt.status !== "success" || chainReceipt.blockNumber.toString() !== receipt.payment.blockNumber) throw new BuyerError("buyer_receipt_invalid");
      let moved = false; let consumed = false;
      for (const log of chainReceipt.logs) {
        if (!sameAddress(log.address, nativeBaseUsdc)) continue;
        try {
          const event = decodeEventLog({ abi: [transfer, used], data: log.data, topics: log.topics });
          if (event.eventName === "Transfer") moved ||= sameAddress(event.args.from, state.buyer) &&
            sameAddress(event.args.to, state.expectedPayTo) && event.args.value === BigInt(quote.protocol.accepts[0]!.amount);
          if (event.eventName === "AuthorizationUsed") consumed ||= sameAddress(event.args.authorizer, state.buyer) &&
            sameAddress(event.args.nonce, state.authorizationNonce);
        } catch { /* Other USDC events are not proof of this payment. */ }
      }
      if (!moved || !consumed) throw new BuyerError("buyer_receipt_invalid");
      return;
    } catch (error) {
      if (error instanceof BuyerError) throw error;
      // Receipt propagation or transport failures can use an independently chain-checked RPC.
    }
  }
  throw new BuyerError("buyer_verifier_unavailable");
}

export async function verifyBuyerReport(state: BuyerState, report: BuyerReport, rpcUrls: readonly string[]) {
  const { quote } = state;
  const { payment, website } = report.evidence;
  const url = canonicalSourceUrl(state.request.targetUrl!).href;
  const completed = Date.parse(report.completedAt);
  const observed = Date.parse(report.observedAt);
  if (!quote || report.id !== quote.jobId || report.evidence.requestHash !== quote.requestHash ||
    report.kind !== (state.request.reportType ?? "data") || canonicalSourceUrl(report.sourceUrl).href !== url ||
    completed > Date.now() + 60_000 || observed < state.createdAt - 60_000 || observed > completed + 60_000 ||
    payment.amount !== quote.protocol.accepts[0]!.amount || !sameAddress(payment.payer, state.buyer) ||
    (report.status === "observed" && (!website || report.kind !== "website" || website.url !== url || website.checkedAt !== report.observedAt))) {
    throw new BuyerError("buyer_receipt_invalid");
  }
  await verifyBuyerPayment(state, { payment }, rpcUrls);
  return { paymentVerified: true as const };
}

export interface BuyerVerification {
  sdkSignatureValid: true;
  paymentVerified: true;
  verification: Awaited<ReturnType<typeof verifyThroughPrimusContract>>;
}
/** Defaults perform SDK, source/claim policy, existing Base verifier and native-USDC event checks. */
export async function verifyBuyerReceipt(state: BuyerState, receipt: BuyerReceipt, options: {
  rpcUrls?: readonly string[]; now?: number;
  // Explicit dependency seams for isolated provider fixtures; the CLI never overrides these.
  signature?: typeof verifySdkSignature;
  contract?: typeof verifyThroughPrimusContract;
  payment?: typeof verifyBuyerPayment;
} = {}): Promise<BuyerVerification> {
  const rpcUrls = options.rpcUrls ?? defaultBuyerRpcs;
  const [baseVerifier] = readVerifierConfiguration({ ATTESTDNS_VERIFIER_NETWORKS: "base" });
  const configuration = { ...baseVerifier!, rpcUrls };
  const quote = state.quote; const completedAt = Date.parse(receipt.completedAt); const now = options.now ?? Date.now();
  const source = canonicalSourceUrl(state.request.targetUrl!);
  const claims = requestedClaims(state.request);
  const primaryDns = claims.length === 0 ? receipt.domain?.dnsProofs[0] : undefined;
  const primaryHash = primaryDns?.requestHash ?? quote?.requestHash;
  if (!quote || receipt.id !== quote.jobId || receipt.requestHash !== quote.requestHash ||
    JSON.stringify(receipt.request) !== JSON.stringify(state.request) ||
    !sameAddress(receipt.payment.payer, state.buyer) || receipt.payment.amount !== quote.protocol.accepts[0]!.amount ||
    completedAt < state.createdAt - 60000 || completedAt > now + 60000 ||
    !sameAddress(receipt.verification.verifier, configuration.address) ||
    receipt.observations.source.requestHash !== primaryHash) throw new BuyerError("buyer_receipt_invalid");
  const checkArtifact = async (proof: BuyerReceipt["proof"], url: string, expectedClaims: typeof claims, hash: string) => {
    const checked = checkAttestationPolicy(proof, {
      sourceUrl: url, method: "GET", recipient: state.request.recipient,
      claims: expectedClaims, context: { attestdnsJob: quote.jobId, requestHash: hash, sourcePolicyVersion: "attestdns-https-v3" },
      algorithmType: "proxytls", notBeforeMs: state.createdAt,
      maxAgeMs: Math.max(300000, quote.protocol.accepts[0]!.maxTimeoutSeconds * 1000), signedHeader: "", signedBody: "",
    }, completedAt);
    if (!await (options.signature ?? verifySdkSignature)(checked.proof)) throw new BuyerError("buyer_receipt_invalid");
    const verification = await (options.contract ?? verifyThroughPrimusContract)(configuration, checked.proof);
    if (verification.valid !== true || verification.network !== "eip155:8453" ||
      !sameAddress(verification.verifier, configuration.address)) throw new BuyerError("buyer_receipt_invalid");
    return { ...checked, verification };
  };
  try {
    // Verify each original DNS reply against the report domain and the local job binding.
    const dnsChecks = await Promise.all(receipt.domain?.dnsProofs.map((part, index) => {
      const query = domainProofRequest(source.hostname, dnsRecordTypes[index]!, state.request.recipient);
      if (!sameAddress(part.verification.verifier, configuration.address)) throw new BuyerError("buyer_receipt_invalid");
      return checkArtifact(part.proof, query.targetUrl!, requestedClaims(query), part.requestHash);
    }) ?? []);
    const checked = primaryDns ? dnsChecks[0]! : await checkArtifact(receipt.proof, source.href, claims, quote.requestHash);
    if ((primaryDns && JSON.stringify(checked.proof) !== JSON.stringify(receipt.proof)) ||
      JSON.stringify(checked.claims) !== JSON.stringify(receipt.claims) ||
      (receipt.domain?.website && receipt.domain.website.url !== source.href)) throw new BuyerError("buyer_receipt_invalid");
    await (options.payment ?? verifyBuyerPayment)(state, receipt, rpcUrls);
    return { sdkSignatureValid: true, paymentVerified: true, verification: checked.verification };
  } catch (error) {
    if (error instanceof BuyerError) throw error;
    if (error instanceof VerifierError && error.code !== "verifier_proof_rejected") throw new BuyerError("buyer_verifier_unavailable");
    throw new BuyerError("buyer_receipt_invalid");
  }
}
