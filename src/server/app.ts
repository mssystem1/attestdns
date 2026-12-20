import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { apiVersion, productName, verifyRequestSchema, type Catalog } from "../shared/contracts.js";
import { openApi } from "./openapi.js";

export function createApp(options: { catalog?: Catalog; verify?: RequestHandler } = {}) {
  const app = express();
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
  const handleError: ErrorRequestHandler = (error: { type?: string }, _request, response, _next) => {
    const oversized = error.type === "entity.too.large";
    response.status(oversized ? 413 : 400).json({ error: {
      code: oversized ? "request_too_large" : "invalid_request_body",
      message: oversized ? "Use a request smaller than 32 KiB." : "Provide a valid JSON request.",
      requestId: response.locals.requestId, retryable: false, paymentState: "not_requested",
    } });
  };
  app.use(handleError);
  return app;
}
