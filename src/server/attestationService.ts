import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { encodePaymentResponseHeader } from "@x402/core/http";
import type { Hex } from "viem";
import { requestedClaims, type VerifyRequest, type WebsiteCheck } from "../shared/contracts.js";
import { connectionReport, verificationReport } from "../shared/report.js";
import { readSignedDnsResponse } from "../shared/domainProof.js";
import type { VerifyDomain } from "./domainEvidence.js";
import type { InspectSource, ObserveWebsite } from "./sourcePreview.js";
import { basePaymentChallenge, bnbMarketplaceJobsPath, createBasePaymentQuote, paymentAuthorizationDeadline, paymentResourceUrl,
  verifyBasePayment, BasePaymentError, type BasePaymentQuote, type BasePaymentVerification, type VerifyBaseAuthorization } from "./basePayment.js";
import type { PaymentConfiguration } from "./paymentConfig.js";
import type { PublicProofEngine, VerifiedPublicProof } from "./publicProofEngine.js";
import { ProofExecutionError } from "./publicProofProtocol.js";
import { SourcePolicy, SourcePolicyError, type DnsAnswer } from "./sourcePolicy.js";
import { capability, digest, JournalError, type JournalStore } from "./journalStore.js";
import { SettlementUncertainError, type CheckedSettlement, type SettlementAdapter } from "./baseSettlement.js";

const retention = 365 * 24 * 3600;
type Stage = "payment_authorized" | "checking" | "proving" | "verifying" | "settling" | "reconciling" | "completed" | "failed" | "cancelled";
export interface AttestationJob {
  revision: number; id: string; stage: Stage; sourceHost: string; owner: string;
  request: VerifyRequest; quote: BasePaymentQuote; recoveryDigest: string;
  createdAt: number; updatedAt: number; payment?: BasePaymentVerification;
  lease?: { token: string; until: number }; result?: VerifiedPublicProof;
  prepaid?: true; website?: WebsiteCheck; malwareFilter?: DnsAnswer["malwareFilter"];
  domainReport?: true; dnsProofs?: VerifiedPublicProof[]; connectionError?: string;
  settlement?: CheckedSettlement; transaction?: Hex; settlementFromBlock?: string;
  error?: { code: string; message: string; retryable: boolean };
}
interface QuoteRecord { quote: BasePaymentQuote; recoveryDigest: string; jobId: string; preflightChecked?: true; prepaid?: true; domainReport?: true }
export class AttestationAccessError extends Error {
  constructor(readonly status = 404) { super("This job is unavailable to the current wallet or recovery token."); this.name = "AttestationAccessError"; }
}
export class AttestationConflictError extends Error {
  constructor() { super("Resume the original job for this payment authorization."); this.name = "AttestationConflictError"; }
}
const idemPattern = /^[A-Za-z0-9_-]{16,128}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function createAttestationService(options: {
  store: JournalStore; payment: PaymentConfiguration; verifyPayment: VerifyBaseAuthorization;
  inspectSource: InspectSource;
  observeWebsite?: ObserveWebsite;
  verifyDomain?: VerifyDomain;
  settlement: SettlementAdapter; engine: PublicProofEngine; sourcePolicy?: SourcePolicy; now?: () => number;
}) {
  const { store } = options; const now = options.now ?? Date.now;
  const policy = options.sourcePolicy ?? new SourcePolicy();
  const controllers = new Map<string, AbortController>();
  const key = (id: string) => "job:" + id;
  const quoteKey = (idem: string) => "quote:" + digest(idem);
  const jobsPath = "/attestdns/api" + (options.payment.network === "bnb" ? bnbMarketplaceJobsPath : "/jobs");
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
    const pollUrl = jobsPath + "/" + job.id;
    return { id: job.id, stage: job.stage, sourceHost: job.sourceHost, createdAt: new Date(job.createdAt).toISOString(),
      updatedAt: new Date(job.updatedAt).toISOString(), retryable: job.stage === "reconciling" || (job.stage !== "completed" && job.stage !== "failed" && job.stage !== "cancelled"),
      paymentState: job.settlement ? "settled" : ["settling", "reconciling"].includes(job.stage) ? "unknown" : "authorized",
      error: job.error, pollUrl, receiptUrl: pollUrl + "/receipt",
      reportUrl: pollUrl + "/report", reportType: job.domainReport ? "domain" : job.request.reportType ?? "data",
      reportStatus: job.stage === "completed" ? (job.result ? "verified" : job.website ? "observed" : "unavailable") : undefined };
  }
  function originalReceipt(job: AttestationJob) {
    if (job.stage !== "completed" || !job.result || !job.settlement) return null;
    return { apiVersion: "1.0.0", product: "AttestDNS by PULSE x402", id: job.id, request: job.request,
      requestHash: job.quote.requestHash, proof: job.result.proof, claims: job.result.claims, verification: job.result.verification,
      observations: { source: job.result.sourceValidation, response: job.result.response }, payment: job.settlement,
      createdAt: new Date(job.createdAt).toISOString(), completedAt: new Date(job.updatedAt).toISOString(),
      paymentResponseHeader: encodePaymentResponseHeader(job.settlement),
      ...(job.dnsProofs && { domain: { dnsProofs: job.dnsProofs.map(({ proof, requestHash, verification }) => ({ proof, requestHash, verification })),
        website: job.website, connectionError: job.connectionError } }) };
  }
  function checkAuthorizationTime(job: AttestationJob) {
    const checkedAt = now();
    const deadline = job.payment && paymentAuthorizationDeadline(job.payment);
    if (!deadline || BigInt(deadline) <= BigInt(Math.floor(checkedAt / 1000))) {
      throw new BasePaymentError("payment_authorization_expired");
    }
    return Number(deadline) * 1000 - checkedAt;
  }
  async function settle(job: AttestationJob) {
    const payment = job.payment;
    if ((!job.prepaid && !job.result) || !payment) throw new AttestationConflictError();
    if (!job.settlementFromBlock) {
      checkAuthorizationTime(job);
      job = await update(job, { settlementFromBlock: await options.settlement.checkpoint() });
    }
    let checked: CheckedSettlement | null = null;
    // Once a settlement was attempted, consult the chain before resubmitting the same authorization.
    if (job.stage === "reconciling" || job.stage === "settling") checked = await options.settlement.reconcile(payment, job.settlementFromBlock!, job.transaction);
    if (!checked) {
      checkAuthorizationTime(job);
      job = await update(job, { stage: "settling", error: undefined });
      try {
        const sent = await options.settlement.settle(payment);
        if (sent.transaction) job = await update(job, { transaction: sent.transaction });
      } catch { /* Reconcile even when the facilitator response was lost. */ }
      checked = await options.settlement.reconcile(payment, job.settlementFromBlock!, job.transaction);
    }
    if (!checked) throw new Error("unconfirmed_settlement");
    if (checked.network !== job.quote.requirements.network || checked.payer.toLowerCase() !== job.owner || checked.amount !== job.quote.requirements.amount) throw new Error("unconfirmed_settlement");
    return update(job, { stage: job.prepaid ? (job.request.reportType === "website" ? "checking" : "proving") : "completed",
      settlement: checked, payment: undefined, lease: job.prepaid ? job.lease : undefined, error: undefined });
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
      if (job.domainReport && !job.result) {
        if (!options.verifyDomain) throw new ProofExecutionError("proof_provider_unavailable");
        const remainingAuthorizationMs = checkAuthorizationTime(job);
        const proofSignal = AbortSignal.any([controller.signal,
          AbortSignal.timeout(Math.max(1, Math.floor(Math.min(205_000, remainingAuthorizationMs))))]);
        job = await update(job, { stage: "proving", error: undefined });
        const execution = { jobId: job.id, verifiedOwner: job.owner, signal: proofSignal, waitForCapacity: true,
          onStage: async (stage: import("./publicProofProtocol.js").PublicProofStage) => {
            const current = await read(id);
            if (current.stage === "cancelled" || current.lease?.token !== token) throw new ProofExecutionError("proof_cancelled");
            job = await update(current, { stage: stage === "verifying" ? "verifying" : "proving",
              error: stage === "waiting_for_capacity" ? { code: "proof_waiting_for_capacity",
                message: "Waiting for a proof worker. Your authorization stays with this report.", retryable: true } : undefined });
          } };
        const dnsProofs = await options.verifyDomain(job.sourceHost, job.request.recipient, execution);
        if (dnsProofs.length !== 2) throw new ProofExecutionError("proof_invalid");
        const lookups = dnsProofs.map(({ proof }) => readSignedDnsResponse(proof));
        if (lookups.some(lookup => lookup.hostname !== job.sourceHost) || lookups[0]?.type !== "A" || lookups[1]?.type !== "AAAA") {
          throw new ProofExecutionError("proof_invalid");
        }
        const blocked = lookups.some(lookup => lookup.blocked);
        let website: WebsiteCheck | undefined;
        let connectionError: string | undefined;
        if (blocked) {
          connectionError = "The signed DNS answer reported a malware or phishing block. The website connection was skipped.";
          if (requestedClaims(job.request).length) throw new SourcePolicyError("source_domain_blocked");
        } else if (options.observeWebsite) {
          try {
            const prepared = await policy.prepare(job.request, proofSignal);
            if (prepared.requestHash !== job.quote.requestHash) throw new BasePaymentError("payment_request_changed");
            website = await options.observeWebsite(prepared);
          } catch (error) {
            if (error instanceof BasePaymentError) throw error;
            connectionError = error instanceof SourcePolicyError || error instanceof ProofExecutionError
              ? error.message : "The HTTPS connection could not be observed.";
          }
        }
        const result = requestedClaims(job.request).length
          ? await options.engine.execute(job.request, { ...execution, expectedRequestHash: job.quote.requestHash }) : dnsProofs[0]!;
        const current = await read(id);
        if (current.stage === "cancelled" || current.lease?.token !== token) return;
        checkAuthorizationTime(current);
        const settlementFromBlock = result.verification.network === current.quote.requirements.network ? result.verification.blockNumber : undefined;
        job = await update(current, { result, dnsProofs, website, connectionError, settlementFromBlock, stage: "settling" });
        await settle(job);
        return;
      }
      if (job.prepaid && !job.settlement) {
        if (!job.settlementFromBlock) {
          checkAuthorizationTime(job);
          job = await update(job, { settlementFromBlock: await options.settlement.checkpoint() });
        }
        job = await settle(job);
      }
      if (job.request.reportType === "website" && !job.domainReport) {
        if (!job.settlement || !options.observeWebsite) throw new SourcePolicyError("source_connection_failed", 503);
        const source = await policy.prepare(job.request, controller.signal);
        if (source.requestHash !== job.quote.requestHash) throw new BasePaymentError("payment_request_changed");
        const website = await options.observeWebsite(source);
        const current = await read(id);
        if (current.lease?.token !== token) return;
        await update(current, { stage: "completed", website, malwareFilter: source.malwareFilter, lease: undefined, error: undefined });
        return;
      }
      if (!job.result) {
        if (!job.prepaid) checkAuthorizationTime(job);
        job = await update(job, { stage: "proving", error: undefined });
        const result = await options.engine.execute(job.request, { jobId: job.id, expectedRequestHash: job.quote.requestHash, verifiedOwner: job.owner, signal: controller.signal,
          onStage: async stage => {
            const current = await read(id);
            if (current.stage === "cancelled" || current.lease?.token !== token) { controller.abort(); throw new ProofExecutionError("proof_cancelled"); }
            job = await update(current, { stage: stage === "verifying" ? "verifying" : "proving" });
          } });
        const current = await read(id);
        if (current.stage === "cancelled" || current.lease?.token !== token) return;
        if (current.prepaid) {
          await update(current, { result, stage: "completed", lease: undefined, error: undefined });
          return;
        }
        const settlementFromBlock = result.verification.network === current.quote.requirements.network ? result.verification.blockNumber : undefined;
        job = await update(current, { result, settlementFromBlock, stage: "settling" });
      }
      await settle(job);
    } catch (error) {
      const current = await read(id);
      if (current.stage === "cancelled" || current.lease?.token !== token) return;
      if (error instanceof JournalError || error instanceof AttestationConflictError) throw error;
      const known = error instanceof ProofExecutionError || error instanceof SourcePolicyError || error instanceof BasePaymentError;
      if (current.settlement) {
        await update(current, { stage: "completed", lease: undefined, error: { code: known ? error.code : "report_observation_unavailable",
          message: known ? error.message : "The service could not complete the source check.", retryable: false } });
      } else if (current.result || (["settling", "reconciling"].includes(current.stage) && !(error instanceof BasePaymentError))) {
        await update(current, { stage: "reconciling", lease: undefined,
          error: { code: "payment_confirmation_pending", message: "Payment confirmation is pending. Resume this job to check the same payment.", retryable: true } });
      } else if (error instanceof SettlementUncertainError) {
        await update(current, { lease: undefined, error: { code: "payment_network_unavailable", message: "The payment network is temporarily unavailable. Resume this job to retry confirmation.", retryable: true } });
      } else {
        await update(current, { stage: "failed", payment: undefined, lease: undefined, error: { code: known ? error.code : "attestation_failed",
          message: known ? error.message : "The job stopped before a confirmed payment.", retryable: false } });
      }
    } finally { if (controllers.get(id) === controller) controllers.delete(id); }
  }
  return {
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
      if (options.verifyDomain && record && !record.domainReport) throw new BasePaymentError("payment_request_changed");
      if (request.reportType === "website" && !options.observeWebsite) throw new SourcePolicyError("source_connection_failed", 503);
      let source = await policy.prepare(request);
      if (options.verifyDomain && isIP(source.hostname)) throw new SourcePolicyError("source_domain_required", 400);
      if (record && record.quote.requestHash !== source.requestHash) throw new BasePaymentError("payment_request_changed");
      if (record && input.quoteId && input.quoteId !== record.quote.id) throw new BasePaymentError("payment_quote_invalid");
      if (record && record.quote.expiresAt <= now()) throw new BasePaymentError("payment_quote_expired");
      if (!record && input.paymentHeader) throw new BasePaymentError("payment_quote_invalid");
      if (!record?.preflightChecked && request.reportType !== "website") {
        await options.inspectSource(source, requestedClaims(request));
        // The free source read can outlive a short DNS TTL. Refresh before signing a quote.
        if (source.destinationExpiresAt <= now()) {
          const fresh = await policy.prepare(request);
          if (fresh.requestHash !== source.requestHash) throw new BasePaymentError("payment_request_changed");
          source = fresh;
        }
      }
      if (!record) {
        record = { quote: createBasePaymentQuote(options.payment, source, idem, now(), input.marketplace), recoveryDigest: digest(recovery), jobId: "att_" + randomBytes(16).toString("hex"),
          preflightChecked: true, ...(options.verifyDomain ? { domainReport: true } : { prepaid: true }) };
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
        createdAt: now(), updatedAt: now(), payment, prepaid: record.prepaid, domainReport: record.domainReport };
      const claimed = await store.claim(key(job.id), job, "authorization:" + payment.authorizationId, retention);
      if (claimed && claimed !== key(job.id)) throw new AttestationConflictError();
      const stored = await read(job.id);
      if (stored.recoveryDigest !== digest(recovery) || stored.quote.requestHash !== source.requestHash) throw new AttestationConflictError();
      await store.index(stored.owner, stored.id, stored.createdAt);
      return { status: 202 as const, job: summary(stored), recoveryToken: recovery, run: () => run(stored.id) };
    },
    async job(id: string, access: { recoveryToken?: string; wallet?: string }) { return summary(await authorize(id, access)); },
    async receipt(id: string, access: { recoveryToken?: string; wallet?: string }) {
      return originalReceipt(await authorize(id, access));
    },
    async deliverable(id: string, access: { recoveryToken?: string; wallet?: string }) {
      const job = await authorize(id, access);
      const receipt = originalReceipt(job);
      const paymentResponseHeader = job.settlement && encodePaymentResponseHeader(job.settlement);
      const report = job.stage === "completed" && job.settlement ? (receipt ?
        verificationReport({ ...receipt, receiptPath: summary(job).receiptUrl }) : connectionReport({
        id: job.id, kind: job.request.reportType ?? "data", sourceUrl: job.request.targetUrl ?? job.sourceHost,
        completedAt: new Date(job.updatedAt).toISOString(), requestHash: job.quote.requestHash, payment: job.settlement,
        website: job.website, malwareFilter: job.malwareFilter, error: job.error,
      })) : null;
      return { job: summary(job), report, receipt, paymentResponseHeader };
    },
    async resume(id: string, access: { recoveryToken?: string; wallet?: string }) {
      const job = await authorize(id, access); return { job: summary(job), run: () => run(job.id) };
    },
    async cancel(id: string, access: { recoveryToken?: string; wallet?: string }) {
      let job = await authorize(id, access);
      if (["settling", "reconciling", "completed"].includes(job.stage) || job.result || job.settlement) throw new AttestationConflictError();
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
