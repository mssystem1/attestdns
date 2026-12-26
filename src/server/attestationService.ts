import { randomBytes } from "node:crypto";
import { encodePaymentResponseHeader } from "@x402/core/http";
import type { Hex } from "viem";
import { requestedClaims, verifyRequestSchema, type VerifyRequest } from "../shared/contracts.js";
import type { CheckSource, InspectSource } from "./sourcePreview.js";
import { basePaymentChallenge, createBasePaymentQuote, paymentResourceUrl, verifyBasePayment, BasePaymentError, type BasePaymentQuote, type BasePaymentVerification, type VerifyBaseAuthorization } from "./basePayment.js";
import type { BasePaymentConfiguration } from "./paymentConfig.js";
import type { PublicProofEngine, VerifiedPublicProof } from "./publicProofEngine.js";
import { ProofExecutionError } from "./publicProofProtocol.js";
import { SourcePolicy, SourcePolicyError } from "./sourcePolicy.js";
import { capability, digest, type JournalStore } from "./journalStore.js";
import type { CheckedSettlement, SettlementAdapter } from "./baseSettlement.js";

const retention = 365 * 24 * 3600;
type Stage = "payment_authorized" | "proving" | "verifying" | "settling" | "reconciling" | "completed" | "failed" | "cancelled";
export interface AttestationJob {
  revision: number; id: string; stage: Stage; sourceHost: string; owner: string;
  request: VerifyRequest; quote: BasePaymentQuote; recoveryDigest: string;
  createdAt: number; updatedAt: number; payment?: BasePaymentVerification;
  lease?: { token: string; until: number }; result?: VerifiedPublicProof;
  settlement?: CheckedSettlement; transaction?: Hex; settlementFromBlock?: string;
  error?: { code: string; message: string; retryable: boolean };
}
interface QuoteRecord { quote: BasePaymentQuote; recoveryDigest: string; jobId: string; preflightChecked?: true }
export class AttestationAccessError extends Error {
  constructor(readonly status = 404) { super("This job is unavailable to the current wallet or recovery token."); this.name = "AttestationAccessError"; }
}
export class AttestationConflictError extends Error {
  constructor() { super("Resume the original job for this payment authorization."); this.name = "AttestationConflictError"; }
}
const idemPattern = /^[A-Za-z0-9_-]{16,128}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function createAttestationService(options: {
  store: JournalStore; payment: BasePaymentConfiguration; verifyPayment: VerifyBaseAuthorization;
  inspectSource: InspectSource;
  checkSource?: CheckSource;
  settlement: SettlementAdapter; engine: PublicProofEngine; sourcePolicy?: SourcePolicy; now?: () => number;
}) {
  const { store } = options; const now = options.now ?? Date.now;
  const policy = options.sourcePolicy ?? new SourcePolicy();
  const controllers = new Map<string, AbortController>();
  const key = (id: string) => "job:" + id;
  const quoteKey = (idem: string) => "quote:" + digest(idem);
  async function read(id: string) {
    if (!/^att_[a-f0-9]{32}$/.test(id)) throw new AttestationAccessError();
    const job = await store.get<AttestationJob>(key(id)); if (!job) throw new AttestationAccessError(); return job;
  }
  async function update(job: AttestationJob, change: Partial<AttestationJob>) {
    const next = { ...job, ...change, revision: job.revision + 1, updatedAt: now() };
    if (!await store.replace(key(job.id), job.revision, next, retention)) throw new AttestationConflictError();
    return next;
  }
  async function authorize(id: string, access: { recoveryToken?: string; wallet?: string }) {
    const job = await read(id);
    if (access.wallet?.toLowerCase() !== job.owner && !(access.recoveryToken && tokenPattern.test(access.recoveryToken) && digest(access.recoveryToken) === job.recoveryDigest)) throw new AttestationAccessError();
    return job;
  }
  function summary(job: AttestationJob) {
    return { id: job.id, stage: job.stage, sourceHost: job.sourceHost, createdAt: new Date(job.createdAt).toISOString(),
      updatedAt: new Date(job.updatedAt).toISOString(), retryable: job.stage === "reconciling" || (job.stage !== "completed" && job.stage !== "failed" && job.stage !== "cancelled"),
      paymentState: job.stage === "completed" ? "settled" : ["settling", "reconciling"].includes(job.stage) ? "unknown" : "authorized",
      error: job.error, pollUrl: "/attestdns/api/jobs/" + job.id, receiptUrl: "/attestdns/api/jobs/" + job.id + "/receipt" };
  }
  async function settle(job: AttestationJob) {
    const payment = job.payment;
    if (!job.result || !job.settlementFromBlock || !payment) throw new AttestationConflictError();
    let checked: CheckedSettlement | null = null;
    // Once a settlement was attempted, consult the chain before resubmitting the same authorization.
    if (job.stage === "reconciling") checked = await options.settlement.reconcile(payment, job.settlementFromBlock, job.transaction);
    if (!checked) {
      job = await update(job, { stage: "settling", error: undefined });
      try {
        const sent = await options.settlement.settle(payment);
        if (sent.transaction) job = await update(job, { transaction: sent.transaction });
      } catch { /* Reconcile even when the facilitator response was lost. */ }
      checked = await options.settlement.reconcile(payment, job.settlementFromBlock!, job.transaction);
    }
    if (!checked) throw new Error("unconfirmed_settlement");
    if (checked.network !== job.quote.requirements.network || checked.payer.toLowerCase() !== job.owner || checked.amount !== job.quote.requirements.amount) throw new Error("unconfirmed_settlement");
    return update(job, { stage: "completed", settlement: checked, payment: undefined, lease: undefined, error: undefined });
  }
  async function run(id: string) {
    let job = await read(id);
    if (["completed", "cancelled", "failed"].includes(job.stage) || (job.lease && job.lease.until > now())) return;
    const token = capability();
    try { job = await update(job, { lease: { token, until: now() + 240_000 } }); }
    catch (error) { if (error instanceof AttestationConflictError) return; throw error; }
    const controller = new AbortController(); controllers.set(id, controller);
    try {
      await store.index(job.owner, job.id, job.createdAt);
      if (!job.result) {
        const payload = job.payment?.paymentPayload.payload as { authorization?: { validBefore?: string } } | undefined;
        if (!payload?.authorization?.validBefore || BigInt(payload.authorization.validBefore) <= BigInt(Math.floor(now() / 1000))) throw new BasePaymentError("payment_authorization_expired");
        job = await update(job, { stage: "proving", error: undefined });
        const result = await options.engine.execute(job.request, { jobId: job.id, expectedRequestHash: job.quote.requestHash, verifiedOwner: job.owner, signal: controller.signal,
          onStage: async stage => {
            const current = await read(id);
            if (current.stage === "cancelled" || current.lease?.token !== token) { controller.abort(); throw new ProofExecutionError("proof_cancelled"); }
            job = await update(current, { stage: stage === "verifying" ? "verifying" : "proving" });
          } });
        const current = await read(id);
        if (current.stage === "cancelled" || current.lease?.token !== token) return;
        job = await update(current, { result, settlementFromBlock: result.verification.blockNumber, stage: "settling" });
      }
      await settle(job);
    } catch (error) {
      const current = await read(id);
      if (current.stage === "cancelled" || current.lease?.token !== token) return;
      if (current.result) {
        await update(current, { stage: "reconciling", lease: undefined,
          error: { code: "payment_confirmation_pending", message: "Payment confirmation is pending. Resume this job; do not make a new payment.", retryable: true } });
      } else {
        const known = error instanceof ProofExecutionError || error instanceof SourcePolicyError || error instanceof BasePaymentError;
        await update(current, { stage: "failed", payment: undefined, lease: undefined, error: { code: known ? error.code : "attestation_failed",
          message: known ? error.message : "Attestation could not be completed. No payment settlement was requested.", retryable: false } });
      }
    } finally { if (controllers.get(id) === controller) controllers.delete(id); }
  }
  return {
    async checkSource(targetUrl: string) {
      if (!options.checkSource) throw new SourcePolicyError("source_connection_failed", 503);
      const request = verifyRequestSchema.parse({ targetUrl, parsePath: "$", recipient: "0x1111111111111111111111111111111111111111" });
      return options.checkSource(await policy.prepare(request));
    },
    async preview(targetUrl: string) {
      const request = verifyRequestSchema.parse({ targetUrl, parsePath: "$", recipient: "0x1111111111111111111111111111111111111111" });
      return options.inspectSource(await policy.prepare(request));
    },
    async request(request: VerifyRequest, input: { idempotencyKey?: string; recoveryToken?: string; quoteId?: string; paymentHeader?: string; marketplace?: boolean }) {
      const idem = input.idempotencyKey ?? capability();
      const recovery = input.recoveryToken ?? capability();
      if (!idemPattern.test(idem) || !tokenPattern.test(recovery)) throw new BasePaymentError("payment_quote_invalid");
      let record = await store.get<QuoteRecord>(quoteKey(idem));
      if (record && record.recoveryDigest !== digest(recovery)) throw new AttestationAccessError();
      const resource = paymentResourceUrl(options.payment, input.marketplace);
      if (record && record.quote.resource.url !== resource) throw new BasePaymentError("payment_request_changed");
      // Recovery of an existing job does not repeat DNS or payment verification after a nonce is consumed.
      if (record) {
        const existing = await store.get<AttestationJob>(key(record.jobId));
        if (existing) {
          if (JSON.stringify(existing.request) !== JSON.stringify(request)) throw new BasePaymentError("payment_request_changed");
          return { status: 202 as const, job: summary(existing), recoveryToken: recovery, run: () => run(existing.id) };
        }
      }
      let source = await policy.prepare(request);
      if (record && record.quote.requestHash !== source.requestHash) throw new BasePaymentError("payment_request_changed");
      if (record && input.quoteId && input.quoteId !== record.quote.id) throw new BasePaymentError("payment_quote_invalid");
      if (record && record.quote.expiresAt <= now()) throw new BasePaymentError("payment_quote_expired");
      if (!record && input.paymentHeader) throw new BasePaymentError("payment_quote_invalid");
      if (!record?.preflightChecked) {
        await options.inspectSource(source, requestedClaims(request));
        // The free source read can outlive a short DNS TTL. Refresh before signing a quote.
        if (source.destinationExpiresAt <= now()) {
          const fresh = await policy.prepare(request);
          if (fresh.requestHash !== source.requestHash) throw new BasePaymentError("payment_request_changed");
          source = fresh;
        }
      }
      if (!record) {
        record = { quote: createBasePaymentQuote(options.payment, source, idem, now(), input.marketplace), recoveryDigest: digest(recovery), jobId: "att_" + randomBytes(16).toString("hex"), preflightChecked: true };
        if (!await store.create(quoteKey(idem), record, 900)) {
          const old = await store.get<QuoteRecord>(quoteKey(idem));
          if (!old || old.recoveryDigest !== record.recoveryDigest || old.quote.requestHash !== source.requestHash || old.quote.resource.url !== resource) throw new AttestationConflictError();
          record = old;
        }
      }
      if (!input.paymentHeader) return { status: 402 as const, challenge: basePaymentChallenge(record.quote),
        quote: record.quote, jobId: record.jobId, idempotencyKey: idem, recoveryToken: recovery };
      const payment = await verifyBasePayment({ quote: record.quote, source, idempotencyKey: idem, paymentHeader: input.paymentHeader }, options.verifyPayment);
      const job: AttestationJob = { revision: 0, id: record.jobId, stage: "payment_authorized", sourceHost: source.hostname,
        owner: payment.payer, request: structuredClone(request), quote: record.quote, recoveryDigest: digest(recovery),
        createdAt: now(), updatedAt: now(), payment };
      const claimed = await store.claim(key(job.id), job, "authorization:" + payment.authorizationId, retention);
      if (claimed && claimed !== key(job.id)) throw new AttestationConflictError();
      const stored = await read(job.id);
      if (stored.recoveryDigest !== digest(recovery) || stored.quote.requestHash !== source.requestHash) throw new AttestationConflictError();
      await store.index(stored.owner, stored.id, stored.createdAt);
      return { status: 202 as const, job: summary(stored), recoveryToken: recovery, run: () => run(stored.id) };
    },
    async job(id: string, access: { recoveryToken?: string; wallet?: string }) { return summary(await authorize(id, access)); },
    async receipt(id: string, access: { recoveryToken?: string; wallet?: string }) {
      const job = await authorize(id, access);
      if (job.stage !== "completed" || !job.result || !job.settlement) return null;
      return { apiVersion: "1.0.0", product: "AttestDNS by PULSE x402", id: job.id, request: job.request,
        requestHash: job.quote.requestHash, proof: job.result.proof, claims: job.result.claims, verification: job.result.verification,
        observations: { source: job.result.sourceValidation, response: job.result.response }, payment: job.settlement,
        createdAt: new Date(job.createdAt).toISOString(), completedAt: new Date(job.updatedAt).toISOString(),
        paymentResponseHeader: encodePaymentResponseHeader(job.settlement) };
    },
    async resume(id: string, access: { recoveryToken?: string; wallet?: string }) {
      const job = await authorize(id, access); return { job: summary(job), run: () => run(job.id) };
    },
    async cancel(id: string, access: { recoveryToken?: string; wallet?: string }) {
      let job = await authorize(id, access);
      if (["settling", "reconciling", "completed"].includes(job.stage) || job.result) throw new AttestationConflictError();
      if (job.stage === "cancelled" || job.stage === "failed") return summary(job);
      job = await update(job, { stage: "cancelled", payment: undefined, lease: undefined }); controllers.get(id)?.abort(); return summary(job);
    },
    async history(wallet: string, before = "+", limit = 20) {
      if ((before !== "+" && !/^\d{16}:att_[a-f0-9]{32}$/.test(before)) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new AttestationAccessError(400);
      const ids = await store.history(wallet.toLowerCase(), before, limit + 1);
      const jobs = await Promise.all(ids.slice(0, limit).map(entry => store.get<AttestationJob>(key(entry.slice(17)))));
      const owned = jobs.filter((job): job is AttestationJob => Boolean(job && job.owner === wallet.toLowerCase()));
      return { jobs: owned.map(summary), next: ids.length > limit ? ids[limit - 1] : null };
    },
    stats: () => store.stats(),
  };
}
export type AttestationService = ReturnType<typeof createAttestationService>;
