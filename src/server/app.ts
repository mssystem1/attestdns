import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { apiVersion, productName, verifyRequestSchema, type Catalog } from "../shared/contracts.js";
import { openApi, bnbOpenApi } from "./openapi.js";
import { SourcePolicy, SourcePolicyError } from "./sourcePolicy.js";
import { RequestBudget } from "./requestBudget.js";
import type { AttestationService } from "./attestationService.js";
import { AttestationAccessError, AttestationConflictError } from "./attestationService.js";
import { allowsAppOrigin, createPurchaseRoutes } from "./purchaseRoutes.js";
import { BasePaymentError, bnbMarketplaceReportUrl } from "./basePayment.js";
import { JournalError } from "./journalStore.js";
import { WalletSessionError, type createWalletSessions } from "./walletSession.js";
import { ProofExecutionError } from "./publicProofProtocol.js";

export function createApp(options: {
  catalog?: Catalog; verify?: RequestHandler; sourcePolicy?: SourcePolicy; requestBudget?: RequestBudget;
  service?: AttestationService; bnbService?: AttestationService; sessions?: ReturnType<typeof createWalletSessions>;
  background?: (work: Promise<unknown>) => void; origin?: string;
} = {}) {
  const app = express();
  const sourcePolicy = options.sourcePolicy ?? new SourcePolicy();
  const requestBudget = options.requestBudget ?? new RequestBudget();
  app.disable("x-powered-by");
  app.use((_request, response, next) => {
    response.locals.requestId = randomUUID();
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Request-ID", response.locals.requestId);
    response.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });
  app.use(express.json({ limit: "32kb", strict: true }));
  const catalog: Catalog = options.catalog ?? {
    apiVersion, product: productName, templates: [], paymentNetworks: [],
    verifierNetworks: [], operations: ["reveal", "equals", "gte"], dynamicUrlsAvailable: false,
  };
  app.get("/healthz", (_request, response) => {
    response.json({ status: "ok", apiVersion, product: productName, ready: Boolean(options.service || options.bnbService || options.verify) });
  });
  app.get("/catalog", (request, response) => {
    const origin = request.get("Origin");
    if (origin && allowsAppOrigin(origin, options.origin)) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.vary("Origin");
    }
    response.json(catalog);
  });
  app.get("/openapi.json", (_request, response) => response.json(options.bnbService ? bnbOpenApi : openApi));
  app.get("/.well-known/termix-agent.json", (_request, response) => {
    const site = "https://www.ai-pulse.tech/attestdns";
    response.json({
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      name: productName,
      description: "Creates domain security reports with Primus proofs for DNS responses, HTTPS observations and optional verified API data. " +
        (options.bnbService ? "Accepts USDT on BNB Smart Chain through the agent API. " : "") +
        (options.service ? "Accepts native USDC on Base. " : "") + "Each new x402 purchase settles after proof verification.",
      image: "https://www.ai-pulse.tech/brand/logo.png",
      services: [
        { name: "web", endpoint: site + "/" },
        { name: "OpenAPI", endpoint: site + "/api/openapi.json", version: "3.1.0" },
        ...(options.bnbService ? [{ name: "x402", endpoint: bnbMarketplaceReportUrl, version: "2" }] : []),
      ],
      x402Support: Boolean(options.service || options.bnbService),
      active: Boolean(options.service || options.bnbService),
      registrations: [],
    });
  });
  if ((options.service || options.bnbService) && options.sessions) app.use(createPurchaseRoutes(options.service, options.sessions, options));
  app.post("/verify", (request, response, next) => {
    const parsed = verifyRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: {
        code: "invalid_request", message: "Review the source and requested claims.",
        requestId: response.locals.requestId, retryable: false, paymentState: "not_requested",
        fields: parsed.error.issues.map(issue => ({ path: issue.path.join("."), message: issue.message })),
      } });
      return;
    }
    request.body = parsed.data;
    next();
  }, (request, response, next) => {
    try { requestBudget.take(request.socket.remoteAddress ?? "unknown"); } catch (error) { next(error); return; }
    const controller = new AbortController();
    const cancel = () => { if (!response.writableEnded) controller.abort(); };
    request.once("aborted", cancel);
    response.once("close", cancel);
    void sourcePolicy.prepare(request.body, controller.signal).then(prepared => {
      if (response.destroyed) return;
      response.locals.preparedSource = prepared;
      next();
    }, next).finally(() => {
      request.removeListener("aborted", cancel);
      response.removeListener("close", cancel);
    });
  }, options.verify ?? ((_request, response) => {
    response.status(503).json({ error: {
      code: "attestation_unavailable", message: "Attestation execution and payment settlement are not configured yet.",
      requestId: response.locals.requestId, retryable: true, paymentState: "not_requested",
    } });
  }));
  app.use((_request, response) => response.status(404).json({ error: {
    code: "route_not_found", message: "This API route is unavailable.",
    requestId: response.locals.requestId, retryable: false, paymentState: "not_requested",
  } }));
  const handleError: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (response.destroyed || response.headersSent) return;
    if (error instanceof ProofExecutionError) { response.status(error.status).json({ error: { code: error.code, message: error.message,
      requestId: response.locals.requestId, retryable: error.retryable, paymentState: "not_requested" } }); return; }
    if (error instanceof BasePaymentError || error instanceof AttestationAccessError || error instanceof AttestationConflictError ||
      error instanceof JournalError || error instanceof WalletSessionError) {
      const status = error instanceof AttestationAccessError ? error.status : error instanceof WalletSessionError ? 401 :
        error instanceof JournalError ? 503 : error instanceof AttestationConflictError ? 409 : error.retryable ? 503 : 409;
      response.status(status).json({ error: { code: error instanceof BasePaymentError ? error.code :
        error instanceof WalletSessionError ? "wallet_session_invalid" : error instanceof JournalError ? "durable_store_unavailable" :
        error instanceof AttestationAccessError ? "job_unavailable" : "job_conflict", message: error.message,
        requestId: response.locals.requestId, retryable: error instanceof JournalError || error instanceof BasePaymentError && error.retryable,
        paymentState: "not_requested" } }); return;
    }
    if (error instanceof SourcePolicyError) {
      const recovery = error.details?.recovery;
      if (recovery?.action === "retry_quote" && recovery.retryAfterSeconds) response.setHeader("Retry-After", String(recovery.retryAfterSeconds));
      else if (error.status === 429 && !recovery) response.setHeader("Retry-After", "5");
      response.status(error.status).json({ error: {
        code: error.code, message: error.message, requestId: response.locals.requestId,
        retryable: error.retryable, paymentState: "not_requested",
        ...error.details,
      } });
      return;
    }
    const type = error && typeof error === "object" && "type" in error ? error.type : undefined;
    const oversized = type === "entity.too.large";
    const malformed = type === "entity.parse.failed";
    response.status(oversized ? 413 : malformed ? 400 : 500).json({ error: {
      code: oversized ? "request_too_large" : malformed ? "invalid_request_body" : "internal_error",
      message: oversized ? "Use a request smaller than 32 KiB." : malformed ? "Provide a valid JSON request." : "The request could not be completed.",
      requestId: response.locals.requestId, retryable: false, paymentState: "not_requested",
    } });
  };
  app.use(handleError);
  return app;
}
