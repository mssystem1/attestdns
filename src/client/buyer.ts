import { randomBytes } from "node:crypto";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { z } from "zod";
import { apiErrorSchema, jobSchema, verifyRequestSchema, walletAddressSchema, type VerifyRequest } from "../shared/contracts.js";
import { canonicalSourceUrl } from "../server/sourcePolicy.js";
import { BuyerError, buyerApiBase, buyerProtocolSchema, buyerReceiptSchema, buyerReportSchema, nativeBaseUsdc, sameAddress,
  usdcAtomic, type BuyerQuote, type BuyerReceipt, type BuyerReport, type BuyerState } from "./contracts.js";
import type { BuyerJournal } from "./journal.js";
import { defaultBuyerRpcs, verifyBuyerReceipt, verifyBuyerReport, type BuyerVerification } from "./verifyReceipt.js";
import { verificationReport, type VerificationReport } from "../shared/report.js";

export type BuyerSigner = ConstructorParameters<typeof ExactEvmScheme>[0];
export interface BuyerOptions {
  journal: BuyerJournal; expectedPayTo: string; signer?: BuyerSigner; apiBase?: string; maxPriceUSDC?: string;
  rpcUrls?: readonly string[]; timeoutMs?: number; requestTimeoutMs?: number; pollMs?: number;
  onStage?: (jobId: string, stage: string) => void;
}
export type BuyerResult = { receipt: BuyerReceipt; verification: BuyerVerification; report: VerificationReport }
  | { receipt: null; verification: { paymentVerified: true }; report: VerificationReport };
const token = () => randomBytes(32).toString("base64url");
const quoteBodySchema = buyerProtocolSchema.extend({
  quote: z.object({ id: z.string().regex(/^attq_[a-f0-9]{32}$/), jobId: z.string().regex(/^att_[a-f0-9]{32}$/),
    requestHash: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: z.string().datetime() }).strict(),
  idempotencyKey: z.string(), recoveryToken: z.string(),
}).strict();
const authorizationSchema = z.object({
  authorization: z.object({ from: walletAddressSchema, to: walletAddressSchema, value: z.string().regex(/^\d+$/),
    nonce: z.string().regex(/^0x[a-fA-F0-9]{64}$/), validAfter: z.string().regex(/^\d+$/), validBefore: z.string().regex(/^\d+$/) }).strict(),
  signature: z.string().regex(/^0x(?:[a-fA-F0-9]{2}){1,4096}$/),
}).strict();

/** Standalone buyer. Only a buyer signer, pinned merchant, budget and private journal are required. */
export function createBuyerClient(options: BuyerOptions, dependencies: {
  fetch?: typeof fetch; verifyReceipt?: (state: BuyerState, receipt: BuyerReceipt) => Promise<BuyerVerification>;
  verifyReport?: (state: BuyerState, report: BuyerReport) => Promise<{ paymentVerified: true }>;
  /** Local HTTP fixtures only. The CLI always requires HTTPS. */ allowLocalHttp?: boolean;
} = {}) {
  let apiBase: string; let maxAmount: string;
  const timeoutMs = options.timeoutMs ?? 240000; const requestTimeoutMs = options.requestTimeoutMs ?? 20000;
  const pollMs = options.pollMs ?? 2500; const rpcUrls = options.rpcUrls ?? defaultBuyerRpcs;
  try {
    const api = new URL(options.apiBase ?? buyerApiBase);
    if ((api.protocol !== "https:" && !(dependencies.allowLocalHttp && api.protocol === "http:" && ["127.0.0.1", "localhost"].includes(api.hostname))) ||
      api.username || api.password || api.search || api.hash || api.pathname.replace(/\/+$/, "") !== "/attestdns/api") throw new Error();
    apiBase = api.origin + "/attestdns/api";
    walletAddressSchema.parse(options.expectedPayTo);
    if (options.signer) walletAddressSchema.parse(options.signer.address);
    maxAmount = usdcAtomic(options.maxPriceUSDC ?? "0.05");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000 ||
      !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 60000 ||
      !Number.isSafeInteger(pollMs) || pollMs < 1 || pollMs > 10000 || !rpcUrls.length || rpcUrls.length > 4 ||
      rpcUrls.some(value => { const u = new URL(value); return u.protocol !== "https:" || Boolean(u.username || u.password || u.hash); })) throw new Error();
  } catch { throw new BuyerError("buyer_configuration_invalid"); }
  const fetcher = dependencies.fetch ?? fetch;
  const verify = dependencies.verifyReceipt ?? ((state, receipt) => verifyBuyerReceipt(state, receipt, { rpcUrls }));
  const verifyReport = dependencies.verifyReport ?? ((state, report) => verifyBuyerReport(state, report, rpcUrls));
  const headers = (state: BuyerState) => ({ "Content-Type": "application/json", "Idempotency-Key": state.idempotencyKey,
    "PULSE-RECOVERY-TOKEN": state.recoveryToken });

  async function call(path: string, init: RequestInit = {}) {
    let response: Response;
    try { response = await fetcher(apiBase + path, { ...init, headers: { Accept: "application/json", ...init.headers },
      credentials: "omit", redirect: "error", signal: AbortSignal.timeout(requestTimeoutMs), cache: "no-store" }); }
    catch { throw new BuyerError("buyer_network_unavailable"); }
    const reader = response.body?.getReader(); if (!reader) throw new BuyerError("buyer_response_invalid");
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!/^application\/(?:json|[a-z0-9!#$&^_.+-]+\+json)$/.test(type)) throw new BuyerError("buyer_response_invalid");
      while (true) {
        let item: ReadableStreamReadResult<Uint8Array>;
        try { item = await reader.read(); } catch { throw new BuyerError("buyer_network_unavailable"); }
        if (item.done) break;
        size += item.value.byteLength; if (size > 262144 || chunks.length >= 8192) throw new BuyerError("buyer_response_invalid"); chunks.push(item.value); }
      const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
      return { response, data };
    } catch (error) { throw error instanceof BuyerError ? error : new BuyerError("buyer_response_invalid"); }
    finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
  async function save(state: BuyerState) { await options.journal.save(state); return state; }
  function validateIdentity(state: BuyerState) {
    if (state.apiBase !== apiBase || !sameAddress(state.expectedPayTo, options.expectedPayTo) ||
      state.maxAmount !== maxAmount || (options.signer && !sameAddress(state.buyer, options.signer.address))) throw new BuyerError("buyer_request_changed");
    requirePublicRequest(state.request);
  }
  function requirePublicRequest(input: unknown): VerifyRequest {
    const parsed = verifyRequestSchema.safeParse(input);
    if (!parsed.success || parsed.data.method !== "GET" || !parsed.data.targetUrl || parsed.data.templateId || parsed.data.sourceProfileId || parsed.data.credentialRef) throw new BuyerError("buyer_request_invalid");
    try { canonicalSourceUrl(parsed.data.targetUrl); } catch { throw new BuyerError("buyer_request_invalid"); }
    return parsed.data;
  }
  async function quote(state: BuyerState): Promise<BuyerQuote> {
    const result = await call("/verify", { method: "POST", headers: headers(state), body: JSON.stringify(state.request) });
    if (result.response.status !== 402) {
      const parsed = apiErrorSchema.safeParse(result.data);
      const error = parsed.success && parsed.data.error.paymentState === "not_requested" ? parsed.data.error : undefined;
      throw new BuyerError("buyer_http_rejected", error && { code: error.code, message: error.message,
        paymentState: "not_requested", retryable: error.retryable, upstreamStatus: error.upstreamStatus, recovery: error.recovery });
    }
    try {
      const body = quoteBodySchema.parse(result.data);
      const rawHeader = result.response.headers.get("PAYMENT-REQUIRED");
      if (!rawHeader || rawHeader.length > 16384) throw new Error();
      const protocol = buyerProtocolSchema.parse(decodePaymentRequiredHeader(rawHeader));
      const fromBody = buyerProtocolSchema.parse({ x402Version: body.x402Version, resource: body.resource, accepts: body.accepts });
      const terms = protocol.accepts[0]!;
      if (JSON.stringify(protocol) !== JSON.stringify(fromBody) || body.idempotencyKey !== state.idempotencyKey || body.recoveryToken !== state.recoveryToken ||
        result.response.headers.get("ATTESTDNS-QUOTE") !== body.quote.id || !sameAddress(terms.asset, nativeBaseUsdc) || !sameAddress(terms.payTo, state.expectedPayTo)) throw new Error();
      if (BigInt(terms.amount) > BigInt(state.maxAmount)) throw new BuyerError("buyer_budget_exceeded");
      const expiresAt = Date.parse(body.quote.expiresAt);
      if (expiresAt <= Date.now() || expiresAt > Date.now() + terms.maxTimeoutSeconds * 1000 + 60000) throw new BuyerError("buyer_quote_expired");
      return { id: body.quote.id, jobId: body.quote.jobId, requestHash: body.quote.requestHash, expiresAt, protocol };
    } catch (error) { throw error instanceof BuyerError ? error : new BuyerError("buyer_quote_invalid"); }
  }
  async function run(state: BuyerState): Promise<BuyerResult> {
    validateIdentity(state);
    if (state.phase === "completed" && state.receipt) {
      const verification = await verify(state, state.receipt);
      return { receipt: state.receipt, verification, report: verificationReport(state.receipt) };
    }
    if (state.phase === "completed" && state.report) return { receipt: null, report: state.report, verification: await verifyReport(state, state.report) };
    if (state.phase === "terminal") throw new BuyerError("buyer_job_failed");
    if (state.phase === "signing" && !state.authorizationNonce) throw new BuyerError("buyer_authorization_uncertain");
    if (!state.quote) state = await save({ ...state, quote: await quote(state) });
    if (state.phase === "prepared") {
      if (!options.signer) throw new BuyerError("buyer_signer_required");
      if (state.quote!.expiresAt <= Date.now()) throw new BuyerError("buyer_quote_expired");
      state = await save({ ...state, phase: "signing" });
      const signer = options.signer; let signingInvoked = false;
      const payer = new x402Client().register("eip155:8453", new ExactEvmScheme({ address: signer.address, signTypedData: async parameters => {
        const message = parameters.message;
        if (signingInvoked) throw new BuyerError("buyer_authorization_uncertain");
        signingInvoked = true;
        const nonce = String(message.nonce ?? "");
        if (Number(parameters.domain.chainId) !== 8453 || !sameAddress(String(parameters.domain.verifyingContract), nativeBaseUsdc) ||
          !["TransferWithAuthorization", "ReceiveWithAuthorization"].includes(parameters.primaryType) ||
          !sameAddress(String(message.from), state.buyer) || !sameAddress(String(message.to), state.expectedPayTo) ||
          String(message.value) !== state.quote!.protocol.accepts[0]!.amount || !/^0x[a-fA-F0-9]{64}$/.test(nonce)) throw new BuyerError("buyer_quote_invalid");
        // Save the nonce before the signer runs, including a crash during wallet/HSM interaction.
        state = await save({ ...state, authorizationNonce: nonce });
        return signer.signTypedData(parameters);
      } }));
      let payload;
      try { payload = await payer.createPaymentPayload(state.quote!.protocol); }
      catch { throw new BuyerError("buyer_authorization_uncertain"); }
      const checked = authorizationSchema.safeParse(payload.payload);
      const authorization = checked.success ? checked.data.authorization : undefined;
      if (!authorization || !sameAddress(authorization.from, state.buyer) || !sameAddress(authorization.to, state.expectedPayTo) ||
        authorization.value !== state.quote!.protocol.accepts[0]!.amount) throw new BuyerError("buyer_quote_invalid");
      state = await save({ ...state, phase: "authorized", paymentHeader: encodePaymentSignatureHeader(payload), authorizationNonce: authorization.nonce });
    }
    const deadline = performance.now() + timeoutMs; let submits = 0; let previous = "";
    const jobPath = "/jobs/" + state.quote!.jobId;
    while (performance.now() < deadline) {
      try {
        const result = await call(jobPath, { headers: headers(state) });
        if (result.response.status === 404) {
          if (state.quote!.expiresAt <= Date.now()) throw new BuyerError("buyer_quote_expired");
          if (!state.paymentHeader) throw new BuyerError("buyer_authorization_uncertain");
          if (submits++ < 2) {
            const started = await call("/verify", { method: "POST", headers: { ...headers(state), "ATTESTDNS-QUOTE": state.quote!.id,
              "PAYMENT-SIGNATURE": state.paymentHeader }, body: JSON.stringify(state.request) });
            if (started.response.status !== 202) throw new BuyerError("buyer_http_rejected");
            const accepted = jobSchema.safeParse((started.data as { job?: unknown })?.job);
            if (!accepted.success || accepted.data.id !== state.quote!.jobId) throw new BuyerError("buyer_response_invalid");
          }
        } else {
          if (result.response.status !== 200) throw new BuyerError("buyer_http_rejected");
          const parsed = jobSchema.safeParse((result.data as { job?: unknown })?.job);
          if (!parsed.success || parsed.data.id !== state.quote!.jobId) throw new BuyerError("buyer_response_invalid");
          const job = parsed.data;
          if (job.stage !== previous) { previous = job.stage; try { options.onStage?.(job.id, job.stage); } catch { /* Observers cannot change payment control. */ } }
          if (job.stage === "failed" || job.stage === "cancelled") { await save({ ...state, phase: "terminal", paymentHeader: undefined }); throw new BuyerError("buyer_job_failed"); }
          if (job.stage === "completed") {
            if (job.reportStatus === "observed" || job.reportStatus === "unavailable") {
              const result = await call(jobPath + "/report", { headers: headers(state) });
              const parsed = buyerReportSchema.safeParse(result.data);
              if (result.response.status !== 200 || !parsed.success) throw new BuyerError("buyer_receipt_invalid");
              const verification = await verifyReport(state, parsed.data);
              await save({ ...state, phase: "completed", report: parsed.data, paymentHeader: undefined });
              return { receipt: null, verification, report: parsed.data };
            }
            const result = await call(jobPath + "/receipt", { headers: headers(state) });
            if (result.response.status !== 200) throw new BuyerError("buyer_response_invalid");
            const parsed = buyerReceiptSchema.safeParse(result.data);
            if (!parsed.success) throw new BuyerError("buyer_receipt_invalid");
            const verification = await verify(state, parsed.data);
            await save({ ...state, phase: "completed", receipt: parsed.data, paymentHeader: undefined });
            return { receipt: parsed.data, verification, report: verificationReport(parsed.data) };
          }
          // Resume also recovers proof work abandoned by a dead server worker.
          // The server's lease makes this a no-op while its original worker is live.
          const resumed = await call(jobPath + "/resume", { method: "POST", headers: headers(state) });
          if (resumed.response.status !== 202) throw new BuyerError("buyer_http_rejected");
        }
      } catch (error) { if (!(error instanceof BuyerError) || error.code !== "buyer_network_unavailable") throw error; }
      await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - performance.now()))));
    }
    throw new BuyerError("buyer_pending");
  }
  return {
    purchase(input: VerifyRequest) {
      return options.journal.withLock(async () => {
        const request = requirePublicRequest(input); const current = await options.journal.load();
        if (current) {
          if (JSON.stringify(current.request) !== JSON.stringify(request)) throw new BuyerError("buyer_request_changed");
          return run(current);
        }
        if (!options.signer) throw new BuyerError("buyer_signer_required");
        return run(await save({ version: 1, phase: "prepared", apiBase, buyer: options.signer.address,
          expectedPayTo: options.expectedPayTo, maxAmount, request, idempotencyKey: token(), recoveryToken: token(), createdAt: Date.now() }));
      });
    },
    resume() { return options.journal.withLock(async () => { const state = await options.journal.load(); if (!state) throw new BuyerError("buyer_journal_invalid"); return run(state); }); },
  };
}
