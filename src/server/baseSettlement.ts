import { createPublicClient, decodeEventLog, http, parseAbiItem, type Hex } from "viem";
import { base } from "viem/chains";
import { z } from "zod";
import type { BasePaymentVerification } from "./basePayment.js";
import type { BaseProviderConfiguration, PaymentNetwork } from "./paymentConfig.js";
import { createCdpAuthHeaders } from "./pulseCdpAuth.js";

export interface CheckedSettlement { success: true; network: PaymentNetwork; payer: string; transaction: Hex; amount: string; blockNumber: string }
export interface SettlementAdapter {
  checkpoint(): Promise<string>;
  settle(payment: BasePaymentVerification): Promise<{ transaction?: Hex }>;
  reconcile(payment: BasePaymentVerification, fromBlock: string, transaction?: Hex): Promise<CheckedSettlement | null>;
}
export class SettlementUncertainError extends Error {
  constructor() { super("Payment confirmation is pending. Resume the same job."); this.name = "SettlementUncertainError"; }
}
const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const used = parseAbiItem("event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)");
const responseSchema = z.object({ success: z.boolean(), transaction: z.string().max(100).optional(), network: z.string().max(100).optional(), payer: z.string().max(100).optional() });
const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

export async function submitFacilitatorSettlement(facilitatorUrl: string, payment: BasePaymentVerification,
  headers: Record<string, string> = {}, fetcher: typeof fetch = fetch): Promise<{ transaction: Hex }> {
  try {
    const response = await fetcher(facilitatorUrl + "/settle", { method: "POST", redirect: "error", credentials: "omit",
      headers: { ...headers, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ x402Version: 2, paymentPayload: payment.paymentPayload, paymentRequirements: payment.requirements }),
      signal: AbortSignal.timeout(20_000) });
    if (!response.ok || !response.body) { await response.body?.cancel(); throw new SettlementUncertainError(); }
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    try { while (true) { const item = await reader.read(); if (item.done) break;
      size += item.value.byteLength; if (size > 65_536 || chunks.length > 2048) throw new SettlementUncertainError(); chunks.push(item.value); }
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    const result = responseSchema.parse(JSON.parse(Buffer.concat(chunks, size).toString("utf8")));
    if (!result.success || result.network !== payment.requirements.network || !same(result.payer, payment.payer) ||
      !/^0x[a-fA-F0-9]{64}$/.test(result.transaction ?? "")) throw new SettlementUncertainError();
    return { transaction: result.transaction as Hex };
  } catch { throw new SettlementUncertainError(); }
}

/** PULSE CDP authentication and exact EIP-3009 settlement, checked against actual Base receipt logs. */
export function createBaseSettlement(configuration: BaseProviderConfiguration, options: { fetch?: typeof fetch } = {}): SettlementAdapter {
  const fetcher = options.fetch ?? fetch;
  const auth = createCdpAuthHeaders(configuration.facilitatorUrl, configuration.cdp.keyId, configuration.cdp.keySecret);
  const clients = configuration.rpcUrls.map(url => createPublicClient({ chain: base, transport: http(url, { timeout: 10_000, retryCount: 0 }) }));
  async function checkedReceipt(client: typeof clients[number], transaction: Hex, payment: BasePaymentVerification): Promise<CheckedSettlement | null> {
    const authorization = (payment.paymentPayload.payload as { authorization: { from: string; to: string; value: string; nonce: string } }).authorization;
    const receipt = await client.getTransactionReceipt({ hash: transaction });
    if (receipt.status !== "success") return null;
    let moved = false; let consumed = false;
    for (const log of receipt.logs) {
      if (!same(log.address, configuration.asset.address)) continue;
      try {
        const parsed = decodeEventLog({ abi: [transfer, used], data: log.data, topics: log.topics });
        if (parsed.eventName === "Transfer") moved ||= same(parsed.args.from, authorization.from) && same(parsed.args.to, authorization.to) && parsed.args.value === BigInt(authorization.value);
        if (parsed.eventName === "AuthorizationUsed") consumed ||= same(parsed.args.authorizer, authorization.from) && same(parsed.args.nonce, authorization.nonce);
      } catch { /* Other native-USDC events are not settlement evidence. */ }
    }
    return moved && consumed ? { success: true, network: "eip155:8453", payer: authorization.from.toLowerCase(),
      transaction, amount: authorization.value, blockNumber: receipt.blockNumber.toString() } : null;
  }
  return {
    async checkpoint() {
      for (const client of clients) {
        try {
          if (await client.getChainId() === 8453) return (await client.getBlockNumber()).toString();
        } catch { /* Try the configured fallback before starting settlement. */ }
      }
      throw new SettlementUncertainError();
    },
    async settle(payment) {
      try {
        if (payment.requirements.network !== configuration.caip2) throw new SettlementUncertainError();
        return await submitFacilitatorSettlement(configuration.facilitatorUrl, payment, (await auth()).settle, fetcher);
      } catch { throw new SettlementUncertainError(); }
    },
    async reconcile(payment, fromBlock, transaction) {
      const authorization = (payment.paymentPayload.payload as { authorization: { from: Hex; nonce: Hex } }).authorization;
      let reachedChain = false;
      for (const client of clients) {
        try {
          if (await client.getChainId() !== 8453) continue;
          if (transaction) { const checked = await checkedReceipt(client, transaction, payment); if (checked) return checked; }
          const latest = await client.getBlockNumber(); const start = BigInt(fromBlock);
          if (start < 0n || start > latest) continue;
          const end = latest < start + 999n ? latest : start + 999n;
          const logs = await client.getLogs({ address: configuration.asset.address, event: used,
            args: { authorizer: authorization.from, nonce: authorization.nonce }, fromBlock: start, toBlock: end, strict: true });
          for (const log of logs) { const checked = await checkedReceipt(client, log.transactionHash, payment); if (checked) return checked; }
          reachedChain = true;
        } catch { /* A lost provider response never becomes a definitive no-payment assertion. */ }
      }
      if (!reachedChain) throw new SettlementUncertainError();
      return null;
    },
  };
}
