import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { verifyRequestSchema, walletAddressSchema } from "../shared/contracts.js";
import type { AttestationService } from "./attestationService.js";
import type { createWalletSessions } from "./walletSession.js";
import { RequestBudget } from "./requestBudget.js";
import { verificationReport, reportMarkdown } from "../shared/report.js";
import { marketplaceReportPath } from "./basePayment.js";
import { marketplaceAuthorization, marketplaceChallenge } from "./marketplacePayment.js";

const challengeSchema = z.object({ wallet: walletAddressSchema }).strict();
const sessionSchema = z.object({ wallet: walletAddressSchema, nonce: z.string().max(100), signature: z.string().max(8194) }).strict();
type Sessions = ReturnType<typeof createWalletSessions>;

export function createPurchaseRoutes(service: AttestationService, sessions: Sessions, options: {
  background?: (work: Promise<unknown>) => void; origin?: string;
} = {}) {
  const routes = Router(); const budget = new RequestBudget();
  const asyncRoute = (handler: (request: Request, response: Response) => Promise<unknown>) =>
    (request: Request, response: Response, next: NextFunction) => { void handler(request, response).catch(next); };
  const background = (work: Promise<unknown>) => { const safe = work.catch(() => undefined); if (options.background) options.background(safe); else void safe; };
  const fail = (response: Response, status: number, code: string, message: string) => response.status(status).json({ error: {
    code, message, requestId: response.locals.requestId, retryable: false, paymentState: "not_requested",
  } });
  routes.use((request, response, next) => {
    const origin = request.get("Origin");
    const pulseAlias = options.origin === "https://ai-pulse.tech" && origin === "https://www.ai-pulse.tech";
    if (origin && options.origin && origin !== options.origin && !pulseAlias && !(!process.env.VERCEL && /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin))) {
      fail(response, 403, "origin_not_allowed", "Use the AttestDNS application origin."); return;
    }
    if (origin) { response.setHeader("Access-Control-Allow-Origin", origin); response.setHeader("Vary", "Origin"); }
    response.setHeader("Access-Control-Expose-Headers", "PAYMENT-REQUIRED, PAYMENT-RESPONSE, ATTESTDNS-QUOTE, Idempotency-Key, Retry-After, X-Request-ID");
    if (request.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Idempotency-Key, PAYMENT-SIGNATURE, ATTESTDNS-QUOTE, PULSE-RECOVERY-TOKEN");
      response.status(204).end(); return;
    }
    try { budget.take(request.socket.remoteAddress ?? "unknown"); next(); } catch (error) { next(error); }
  });
  async function access(request: Request) {
    const recoveryToken = request.get("PULSE-RECOVERY-TOKEN");
    if (recoveryToken) return { recoveryToken };
    const authorization = request.get("Authorization");
    const wallet = authorization ? await sessions.authenticate(authorization.replace(/^Bearer /, "")) : undefined;
    return { wallet, recoveryToken };
  }
  routes.post("/verify", asyncRoute(async (request, response) => {
    const parsed = verifyRequestSchema.safeParse(request.body);
    if (!parsed.success) return fail(response, 400, "invalid_request", "Review the HTTPS source, recipient and claims.");
    const result = await service.request(parsed.data, { idempotencyKey: request.get("Idempotency-Key"),
      recoveryToken: request.get("PULSE-RECOVERY-TOKEN"), quoteId: request.get("ATTESTDNS-QUOTE"), paymentHeader: request.get("PAYMENT-SIGNATURE") });
    if (result.status === 402) {
      response.set(result.challenge.headers); response.setHeader("Idempotency-Key", result.idempotencyKey);
      return response.status(402).json({ ...result.challenge.body, quote: { ...result.challenge.body.quote, jobId: result.jobId },
        idempotencyKey: result.idempotencyKey, recoveryToken: result.recoveryToken });
    }
    background(result.run()); response.setHeader("Retry-After", "2");
    return response.status(202).json({ job: result.job, statusUrl: result.job.pollUrl, recoveryToken: result.recoveryToken });
  }));
  routes.post(marketplaceReportPath, asyncRoute(async (request, response) => {
    const parsed = verifyRequestSchema.safeParse(request.body);
    if (!parsed.success) return fail(response, 400, "invalid_request", "Provide an HTTPS data source, a claim and the report recipient.");
    const header = request.get("PAYMENT-SIGNATURE");
    const continuation = header ? marketplaceAuthorization(header) : {};
    const result = await service.request(parsed.data, { ...continuation, marketplace: true });
    if (result.status === 402) {
      const challenge = marketplaceChallenge(result.quote, result.idempotencyKey, result.recoveryToken);
      response.setHeader("PAYMENT-REQUIRED", challenge.header);
      return response.status(402).json({ ...challenge.protocol, quote: { id: result.quote.id,
        expiresAt: new Date(result.quote.expiresAt).toISOString(), jobId: result.jobId } });
    }
    const work = result.run();
    background(work);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([work.catch(() => undefined), new Promise<void>(resolve => { timer = setTimeout(resolve, 18_000); })]);
    } finally { clearTimeout(timer); }
    const access = { recoveryToken: result.recoveryToken };
    const receipt = await service.receipt(result.job.id, access);
    if (receipt) {
      response.setHeader("PAYMENT-RESPONSE", receipt.paymentResponseHeader);
      return response.json({ report: verificationReport(receipt), receipt });
    }
    const job = await service.job(result.job.id, access);
    const recovery = { job, statusUrl: job.pollUrl, reportUrl: "/attestdns/api/jobs/" + job.id + "/report",
      recoveryHeader: "PULSE-RECOVERY-TOKEN", recoveryToken: result.recoveryToken };
    if (job.stage === "failed" || job.stage === "cancelled") return response.status(422).json(recovery);
    response.setHeader("Retry-After", "2");
    return response.status(202).json(recovery);
  }));
  routes.post("/source/preview", asyncRoute(async (request, response) => {
    const parsed = z.object({ targetUrl: z.string().min(1).max(2048) }).strict().safeParse(request.body);
    if (!parsed.success) return fail(response, 400, "invalid_request", "Enter a valid HTTPS data address.");
    return response.json(await service.preview(parsed.data.targetUrl));
  }));
  routes.post("/source/check", asyncRoute(async (request, response) => {
    const parsed = z.object({ targetUrl: z.string().min(1).max(2048) }).strict().safeParse(request.body);
    if (!parsed.success) return fail(response, 400, "invalid_request", "Enter a website or public API address.");
    return response.json(await service.checkSource(parsed.data.targetUrl));
  }));
  routes.post("/auth/challenge", asyncRoute(async (request, response) => {
    const parsed = challengeSchema.safeParse(request.body); if (!parsed.success) return fail(response, 400, "invalid_wallet", "Provide the connected wallet address.");
    return response.json(await sessions.challenge(parsed.data.wallet));
  }));
  routes.post("/auth/session", asyncRoute(async (request, response) => {
    const parsed = sessionSchema.safeParse(request.body); if (!parsed.success) return fail(response, 400, "invalid_session_request", "Provide the wallet-signed history challenge.");
    const session = await sessions.authorize(parsed.data.nonce, parsed.data.signature);
    if (session.wallet !== parsed.data.wallet.toLowerCase()) return fail(response, 401, "wallet_session_invalid", "Use the wallet that signed the challenge.");
    return response.json(session);
  }));
  routes.get("/history", asyncRoute(async (request, response) => {
    const { wallet } = await access(request); if (!wallet) return fail(response, 401, "wallet_session_required", "Sign in to view this wallet's private attestation history.");
    const cursor = typeof request.query.cursor === "string" ? request.query.cursor : "+";
    return response.json(await service.history(wallet, cursor));
  }));
  routes.get("/stats", asyncRoute(async (_request, response) => response.json({ ...await service.stats(), network: "eip155:8453", updatedAt: new Date().toISOString() })));
  routes.get("/jobs/:id", asyncRoute(async (request, response) => response.json({ job: await service.job(request.params.id!, await access(request)) })));
  const receipt = asyncRoute(async (request, response) => {
    const result = await service.receipt(request.params.id!, await access(request));
    if (!result) return response.status(202).json({ job: await service.job(request.params.id!, await access(request)) });
    response.setHeader("PAYMENT-RESPONSE", result.paymentResponseHeader); return response.json(result);
  });
  routes.get("/jobs/:id/receipt", receipt); routes.get("/receipts/:id", receipt);
  routes.get("/jobs/:id/report", asyncRoute(async (request, response) => {
    const owner = await access(request);
    const original = await service.receipt(request.params.id!, owner);
    if (!original) return response.status(202).json({ job: await service.job(request.params.id!, owner) });
    const report = verificationReport(original);
    if (request.query.format === "markdown") return response.type("text/markdown").send(reportMarkdown(report));
    return response.json(report);
  }));
  routes.post("/jobs/:id/resume", asyncRoute(async (request, response) => {
    const result = await service.resume(request.params.id!, await access(request)); background(result.run());
    response.setHeader("Retry-After", "2"); return response.status(202).json({ job: result.job });
  }));
  routes.delete("/jobs/:id", asyncRoute(async (request, response) => response.json({ job: await service.cancel(request.params.id!, await access(request)) })));
  return routes;
}
