import { PERMIT2_ADDRESS, x402ExactPermit2ProxyABI, x402ExactPermit2ProxyAddress } from "@x402/evm";
import { createPublicClient, decodeEventLog, decodeFunctionData, http, parseAbi, parseAbiItem, type Address, type Hex, type TransactionReceipt } from "viem";
import { bsc } from "viem/chains";
import { readBnbAuthorization, type BasePaymentVerification } from "./basePayment.js";
import { SettlementUncertainError, submitFacilitatorSettlement, type CheckedSettlement, type SettlementAdapter } from "./baseSettlement.js";
import type { BnbPaymentConfiguration } from "./paymentConfig.js";

const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const permit2 = parseAbi(["function nonceBitmap(address owner, uint256 wordPos) view returns (uint256)"]);
const same = (left: string | null | undefined, right: string) => left?.toLowerCase() === right.toLowerCase();

/** A transfer alone cannot bind a BNB receipt to the Permit2 authorization for this report. */
export function matchBnbSettlement(payment: BasePaymentVerification, receipt: TransactionReceipt,
  transaction: { to: Address | null; input: Hex }): CheckedSettlement | null {
  if (payment.requirements.network !== "eip155:56" || receipt.status !== "success" ||
    !same(transaction.to, x402ExactPermit2ProxyAddress)) return null;
  const authorization = readBnbAuthorization(payment);
  try {
    const call = decodeFunctionData({ abi: x402ExactPermit2ProxyABI, data: transaction.input });
    if (call.functionName !== "settle" && call.functionName !== "settleWithPermit") return null;
    const [permit, owner, witness] = call.functionName === "settle" ? call.args : [call.args[1], call.args[2], call.args[3]] as const;
    if (!same(owner, authorization.from) || !same(owner, payment.payer) || !same(witness.to, authorization.witness.to) ||
      witness.validAfter !== BigInt(authorization.witness.validAfter) || permit.nonce !== BigInt(authorization.nonce) ||
      permit.deadline !== BigInt(authorization.deadline) || !same(permit.permitted.token, authorization.permitted.token) ||
      permit.permitted.amount !== BigInt(authorization.permitted.amount)) return null;
  } catch { return null; }
  const moved = receipt.logs.some(log => {
    if (!same(log.address, payment.requirements.asset)) return false;
    try {
      const { args } = decodeEventLog({ abi: [transfer], data: log.data, topics: log.topics });
      return same(args.from, payment.payer) && same(args.to, payment.requirements.payTo) && args.value === BigInt(payment.requirements.amount);
    } catch { return false; }
  });
  return moved ? { success: true, network: "eip155:56", payer: payment.payer, transaction: receipt.transactionHash,
    amount: payment.requirements.amount, blockNumber: receipt.blockNumber.toString() } : null;
}

export function createBnbSettlement(configuration: BnbPaymentConfiguration, options: { fetch?: typeof fetch } = {}): SettlementAdapter {
  const clients = configuration.rpcUrls.map(url => createPublicClient({ chain: bsc, transport: http(url, { timeout: 9000, retryCount: 0 }) }));
  async function checked(client: typeof clients[number], hash: Hex, payment: BasePaymentVerification, start: bigint) {
    const receipt = await client.getTransactionReceipt({ hash }).catch(() => null);
    if (!receipt || receipt.blockNumber < start || receipt.status !== "success") return null;
    return matchBnbSettlement(payment, receipt, await client.getTransaction({ hash }));
  }

  return {
    async checkpoint() {
      for (const client of clients) {
        try {
          if (await client.getChainId() === configuration.chainId) return (await client.getBlockNumber()).toString();
        } catch { /* Try the next BNB RPC before submitting settlement. */ }
      }
      throw new SettlementUncertainError();
    },
    settle(payment) {
      if (payment.requirements.network !== configuration.caip2) throw new SettlementUncertainError();
      return submitFacilitatorSettlement(configuration.facilitatorUrl, payment, {}, options.fetch);
    },
    async reconcile(payment, fromBlock, transaction) {
      if (payment.requirements.network !== configuration.caip2) throw new SettlementUncertainError();
      const authorization = readBnbAuthorization(payment);
      const nonce = BigInt(authorization.nonce);
      const start = BigInt(fromBlock);
      let sawUnused = false;
      let sawUsed = false;
      for (const client of clients) {
        try {
          if (await client.getChainId() !== configuration.chainId) continue;
          if (transaction) {
            const receipt = await checked(client, transaction, payment, start);
            if (receipt) return receipt;
          }
          const bitmap = await client.readContract({ address: PERMIT2_ADDRESS, abi: permit2, functionName: "nonceBitmap",
            args: [authorization.from as Address, nonce >> 8n] });
          if ((bitmap & (1n << (nonce & 255n))) === 0n) { sawUnused = true; continue; }
          sawUsed = true;
          const latest = await client.getBlockNumber();
          const end = latest < start + 3999n ? latest : start + 3999n;
          for (let block = start; block <= end; block += 500n) {
            const logs = await client.getLogs({ address: configuration.asset.address, event: transfer,
              args: { from: authorization.from as Address, to: configuration.payTo }, fromBlock: block,
              toBlock: end < block + 499n ? end : block + 499n, strict: true });
            for (const log of logs) {
              if (log.args.value !== BigInt(payment.requirements.amount)) continue;
              const receipt = await checked(client, log.transactionHash, payment, start);
              if (receipt) return receipt;
            }
          }
        } catch { /* Pending or uncertain receipts can be recovered from another RPC. */ }
      }
      if (sawUsed || !sawUnused) throw new SettlementUncertainError();
      return null;
    },
  };
}
