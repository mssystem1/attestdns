import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { apiVersion, productName, verifyRequestSchema, type Catalog } from "../shared/contracts.js";
import { openApi } from "./openapi.js";
import { SourcePolicy, SourcePolicyError } from "./sourcePolicy.js";
import { RequestBudget } from "./requestBudget.js";

export function createApp(options: {
  catalog?: Catalog; verify?: RequestHandler; sourcePolicy?: SourcePolicy; requestBudget?: RequestBudget;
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
    response.json({ status: "ok", apiVersion, product: productName, ready: Boolean(options.verify) });
  });
  app.get("/catalog", (_request, response) => response.json(catalog));
  app.get("/openapi.json", (_request, response) => response.json(openApi));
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
      code: "attestation_unavailable", message: "The attestation service is awaiting source and payment qualification.",
      requestId: response.locals.requestId, retryable: true, paymentState: "not_requested",
    } });
  }));
  app.use((_request, response) => response.status(404).json({ error: {
    code: "route_not_found", message: "This API route is unavailable.",
    requestId: response.locals.requestId, retryable: false, paymentState: "not_requested",
  } }));
  const handleError: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (response.destroyed || response.headersSent) return;
    if (error instanceof SourcePolicyError) {
      if (error.status === 429) response.setHeader("Retry-After", "5");
      response.status(error.status).json({ error: {
        code: error.code, message: error.message, requestId: response.locals.requestId,
        retryable: error.retryable, paymentState: "not_requested",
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
