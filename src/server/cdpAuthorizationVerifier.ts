import { z } from "zod";
import { walletAddressSchema } from "../shared/contracts.js";
import { BasePaymentError, type VerifyBaseAuthorization } from "./basePayment.js";
import type { BaseProviderConfiguration } from "./paymentConfig.js";
import { createCdpAuthHeaders } from "./pulseCdpAuth.js";

const responseSchema = z.discriminatedUnion("isValid", [
  z.object({ isValid: z.literal(true), payer: walletAddressSchema.optional() }),
  z.object({ isValid: z.literal(false) }),
]);

type VerifierOptions = { fetch?: typeof fetch; timeoutMs?: number };

export function createCdpAuthorizationVerifier(configuration: BaseProviderConfiguration, options: VerifierOptions = {}): VerifyBaseAuthorization {
  const authenticate = createCdpAuthHeaders(configuration.facilitatorUrl, configuration.cdp.keyId, configuration.cdp.keySecret);
  return createFacilitatorAuthorizationVerifier(configuration.facilitatorUrl, { ...options, headers: async () => (await authenticate()).verify });
}

export function createFacilitatorAuthorizationVerifier(facilitatorUrl: string, options: VerifierOptions & {
  headers?: () => Promise<Record<string, string>>;
} = {}): VerifyBaseAuthorization {
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw new Error("Invalid payment verifier deadline");
  const fetcher = options.fetch ?? fetch;
  return async (paymentPayload, paymentRequirements, callOptions) => {
    const controller = new AbortController();
    const cancel = () => controller.abort(new BasePaymentError("payment_cancelled"));
    if (callOptions?.signal?.aborted) cancel();
    callOptions?.signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => controller.abort(new BasePaymentError("payment_facilitator_timeout")), timeoutMs);
    let onAbort: (() => void) | undefined;
    async function request() {
      controller.signal.throwIfAborted();
      const body = JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements });
      if (Buffer.byteLength(body) > 32_768) throw new BasePaymentError("payment_payload_invalid");
      const headers = await options.headers?.() ?? {};
      controller.signal.throwIfAborted();
      const response = await fetcher(facilitatorUrl + "/verify", {
        method: "POST", headers: { ...headers, Accept: "application/json", "Content-Type": "application/json" },
        body, redirect: "error", credentials: "omit", signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new BasePaymentError(response.status === 401 || response.status === 403 ? "payment_facilitator_auth_denied" :
          response.status === 400 || response.status === 422 ? "payment_rejected" : "payment_facilitator_unavailable");
      }
      const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      const length = response.headers.get("content-length");
      if (!/^application\/(?:json|[a-z0-9!#$&^_.+-]+\+json)$/.test(mime) ||
        (length && /^[0-9]+$/.test(length) && Number(length) > 65_536)) {
        await response.body?.cancel().catch(() => undefined);
        throw new BasePaymentError("payment_facilitator_unavailable");
      }
      const reader = response.body?.getReader();
      if (!reader) throw new BasePaymentError("payment_facilitator_unavailable");
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          controller.signal.throwIfAborted();
          const item = await reader.read();
          if (item.done) break;
          size += item.value.byteLength;
          if (size > 65_536 || chunks.length >= 2048) throw new BasePaymentError("payment_facilitator_unavailable");
          chunks.push(item.value);
        }
        return responseSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))));
      } catch (error) { await reader.cancel().catch(() => undefined); throw error; }
      finally { reader.releaseLock(); }
    }
    try {
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(controller.signal.reason);
        controller.signal.addEventListener("abort", onAbort, { once: true });
        if (controller.signal.aborted) onAbort();
      });
      return await Promise.race([request(), aborted]);
    } catch (error) {
      const reason = controller.signal.aborted ? controller.signal.reason : error;
      throw reason instanceof BasePaymentError ? reason : new BasePaymentError("payment_facilitator_unavailable");
    } finally {
      clearTimeout(timer);
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
      callOptions?.signal?.removeEventListener("abort", cancel);
    }
  };
}
