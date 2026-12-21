import { encodeFunctionData, type Hex } from "viem";
import { z } from "zod";
import { walletAddressSchema } from "../shared/contracts.js";
import type { BaseProviderConfiguration } from "./paymentConfig.js";
import { createCdpAuthHeaders } from "./pulseCdpAuth.js";

type CheckCode = "provider_timeout" | "provider_cancelled" | "provider_unavailable" | "provider_response_invalid" |
  "payment_rpc_wrong_chain" | "payment_asset_code_missing" | "payment_asset_decimals_mismatch" |
  "payment_asset_eip3009_unavailable" | "facilitator_auth_denied" | "facilitator_unsupported";
class CheckError extends Error {
  constructor(readonly code: CheckCode) { super(code); }
}
type Failure = { ok: false; code: CheckCode };
export interface BaseProviderReadiness {
  network: "eip155:8453";
  rpc: { ok: true; chainId: 8453; asset: string; decimals: 6; eip3009Read: true } | Failure;
  facilitator: { ok: true; x402Version: 2; scheme: "exact"; signerCount: number } | Failure;
  checksPass: boolean;
}
export const baseTokenReadinessAbi = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "authorizationState", stateMutability: "view",
    inputs: [{ name: "authorizer", type: "address" }, { name: "nonce", type: "bytes32" }], outputs: [{ type: "bool" }] },
] as const;
const supportedSchema = z.object({
  kinds: z.array(z.object({ x402Version: z.number().int(), scheme: z.string(), network: z.string() }).passthrough()).max(1024),
  signers: z.record(z.string(), z.array(z.string().max(128)).max(128)).default({}),
}).passthrough();

/** Read-only provider preconditions. This neither enables a rail nor verifies/settles a buyer payment. */
export async function probeBasePaymentProvider(configuration: BaseProviderConfiguration, options: {
  timeoutMs?: number; signal?: AbortSignal; fetch?: typeof fetch;
} = {}): Promise<BaseProviderReadiness> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw new Error("Invalid payment provider probe deadline");
  const controller = new AbortController();
  const cancel = () => controller.abort(new CheckError("provider_cancelled"));
  if (options.signal?.aborted) cancel();
  options.signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new CheckError("provider_timeout")), timeoutMs);
  const fetcher = options.fetch ?? fetch;
  const failure = (error: unknown): Failure => {
    const reason = controller.signal.aborted ? controller.signal.reason : error;
    return { ok: false, code: reason instanceof CheckError ? reason.code : "provider_unavailable" };
  };

  async function json(url: string, init: RequestInit, maxBytes: number, authError: CheckCode = "provider_unavailable"): Promise<unknown> {
    controller.signal.throwIfAborted();
    const response = await fetcher(url, { ...init, redirect: "error", signal: controller.signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new CheckError(response.status === 401 || response.status === 403 ? authError : "provider_unavailable");
    }
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!/^application\/(?:json|[a-z0-9!#$&^_.+-]+\+json)$/.test(contentType)) {
      await response.body?.cancel().catch(() => undefined);
      throw new CheckError("provider_response_invalid");
    }
    const declared = response.headers.get("content-length");
    if (declared && /^[0-9]+$/.test(declared) && Number(declared) > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new CheckError("provider_response_invalid");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new CheckError("provider_response_invalid");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        controller.signal.throwIfAborted();
        const item = await reader.read();
        if (item.done) break;
        size += item.value.byteLength;
        if (size > maxBytes || chunks.length >= 8192) throw new CheckError("provider_response_invalid");
        chunks.push(item.value);
      }
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      if (error instanceof CheckError || controller.signal.aborted) throw error;
      throw new CheckError("provider_response_invalid");
    } finally { reader.releaseLock(); }
  }

  async function rpcProbe(): Promise<BaseProviderReadiness["rpc"]> {
    let last: unknown = new CheckError("provider_unavailable");
    for (const url of configuration.rpcUrls) {
      let sequence = 0;
      async function rpc(method: "eth_chainId" | "eth_getCode" | "eth_call", params: unknown[]): Promise<unknown> {
        const id = ++sequence;
        const result = await json(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }, 65_536);
        if (!result || typeof result !== "object" || !("id" in result) || result.id !== id ||
          !("jsonrpc" in result) || result.jsonrpc !== "2.0" || "error" in result || !("result" in result)) {
          throw new CheckError("provider_response_invalid");
        }
        return result.result;
      }
      try {
        const chain = await rpc("eth_chainId", []);
        if (typeof chain !== "string" || !/^0x[0-9a-fA-F]+$/.test(chain)) throw new CheckError("provider_response_invalid");
        if (BigInt(chain) !== BigInt(configuration.chainId)) throw new CheckError("payment_rpc_wrong_chain");
        const code = await rpc("eth_getCode", [configuration.asset.address, "latest"]);
        if (typeof code !== "string" || !/^0x(?:[0-9a-fA-F]{2})+$/.test(code)) throw new CheckError("payment_asset_code_missing");
        const decimals = await rpc("eth_call", [{ to: configuration.asset.address,
          data: encodeFunctionData({ abi: baseTokenReadinessAbi, functionName: "decimals" }) }, "latest"]);
        if (typeof decimals !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(decimals) || BigInt(decimals) !== 6n) {
          throw new CheckError("payment_asset_decimals_mismatch");
        }
        const authorization = await rpc("eth_call", [{ to: configuration.asset.address, data: encodeFunctionData({
          abi: baseTokenReadinessAbi, functionName: "authorizationState",
          args: ["0x0000000000000000000000000000000000000000", ("0x" + "0".repeat(64)) as Hex],
        }) }, "latest"]);
        if (typeof authorization !== "string" || !/^0x0{63}[01]$/i.test(authorization)) throw new CheckError("payment_asset_eip3009_unavailable");
        return { ok: true, chainId: 8453, asset: configuration.asset.address, decimals: 6, eip3009Read: true };
      } catch (error) { last = error; if (controller.signal.aborted) break; }
    }
    return failure(last);
  }

  async function facilitatorProbe(): Promise<BaseProviderReadiness["facilitator"]> {
    try {
      controller.signal.throwIfAborted();
      const auth = await createCdpAuthHeaders(configuration.facilitatorUrl, configuration.cdp.keyId, configuration.cdp.keySecret)();
      const supported = supportedSchema.safeParse(await json(configuration.facilitatorUrl + "/supported", {
        method: "GET", headers: { ...auth.supported, Accept: "application/json" },
      }, 262_144, "facilitator_auth_denied"));
      if (!supported.success) throw new CheckError("provider_response_invalid");
      const match = supported.data.kinds.some(kind => kind.x402Version === 2 && kind.scheme === "exact" &&
        (kind.network === configuration.caip2 || kind.network === "eip155:*"));
      if (!match) throw new CheckError("facilitator_unsupported");
      const signers = supported.data.signers[configuration.caip2] ?? supported.data.signers["eip155:*"] ?? [];
      if (!signers.length || !signers.every(value => walletAddressSchema.safeParse(value).success)) {
        throw new CheckError("provider_response_invalid");
      }
      return { ok: true, x402Version: 2, scheme: "exact", signerCount: new Set(signers.map(value => value.toLowerCase())).size };
    } catch (error) { return failure(error); }
  }

  let rpc: BaseProviderReadiness["rpc"] | undefined;
  let facilitator: BaseProviderReadiness["facilitator"] | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", onAbort, { once: true });
      if (controller.signal.aborted) onAbort();
    });
    await Promise.race([Promise.all([
      rpcProbe().then(value => { rpc = value; }), facilitatorProbe().then(value => { facilitator = value; }),
    ]), aborted]).catch(error => {
      rpc ??= failure(error);
      facilitator ??= failure(error);
    });
    return { network: configuration.caip2, rpc: rpc!, facilitator: facilitator!, checksPass: Boolean(rpc?.ok && facilitator?.ok) };
  } finally {
    clearTimeout(timer);
    if (onAbort) controller.signal.removeEventListener("abort", onAbort);
    options.signal?.removeEventListener("abort", cancel);
  }
}
