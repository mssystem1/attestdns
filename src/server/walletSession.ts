import { verifyMessage } from "viem";
import { walletAddressSchema } from "../shared/contracts.js";
import { capability, digest, type JournalStore } from "./journalStore.js";

export class WalletSessionError extends Error {
  constructor() { super("Sign a new AttestDNS history access request with the connected wallet."); this.name = "WalletSessionError"; }
}
interface Challenge { wallet: string; message: string; expiresAt: number }
interface Session { wallet: string; expiresAt: number }

/** Adapts PULSE reportHistoryAuth's wallet/nonce/session flow; nonces are consumed atomically. */
export function createWalletSessions(store: JournalStore, origin: string, options: {
  now?: () => number; verify?: (input: { address: `0x${string}`; message: string; signature: `0x${string}` }) => Promise<boolean>;
} = {}) {
  const now = options.now ?? Date.now;
  const verifier = options.verify ?? verifyMessage;
  return {
    async challenge(address: string) {
      const wallet = walletAddressSchema.parse(address).toLowerCase();
      const nonce = capability(); const expiresAt = now() + 300_000;
      const message = ["AttestDNS by PULSE x402 — private history access", "", "Wallet: " + wallet,
        "Origin: " + new URL(origin).origin, "Chain: eip155:8453", "Nonce: " + nonce,
        "Expires: " + new Date(expiresAt).toISOString(), "", "Read access and receipt-bound recovery of this wallet's already authorized AttestDNS jobs.",
        "This signature cannot authorize a payment, transaction or credential grant."].join("\n");
      await store.put("challenge:" + digest(nonce), { wallet, message, expiresAt }, 300);
      return { nonce, message, expiresAt };
    },
    async authorize(nonce: string, signature: string) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(nonce) || !/^0x(?:[a-fA-F0-9]{2}){1,4096}$/.test(signature)) throw new WalletSessionError();
      const challenge = await store.consume<Challenge>("challenge:" + digest(nonce));
      if (!challenge || challenge.expiresAt <= now()) throw new WalletSessionError();
      let valid = false;
      try { valid = await verifier({ address: challenge.wallet as `0x${string}`, message: challenge.message, signature: signature as `0x${string}` }); } catch { /* fail closed */ }
      if (!valid) throw new WalletSessionError();
      const token = capability(); const expiresAt = now() + 900_000;
      await store.put("session:" + digest(token), { wallet: challenge.wallet, expiresAt }, 900);
      return { token, wallet: challenge.wallet, expiresAt };
    },
    async authenticate(token: string) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new WalletSessionError();
      const session = await store.get<Session>("session:" + digest(token));
      if (!session || session.expiresAt <= now()) throw new WalletSessionError();
      return session.wallet;
    },
  };
}
