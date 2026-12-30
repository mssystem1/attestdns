import { z } from "zod";
import {
  apiErrorSchema, apiVersion, catalogSchema, jobSchema, paymentOptionSchema,
  productName, verifyRequestSchema,
} from "../shared/contracts.js";
import { bnbMarketplaceJobsPath, bnbMarketplaceReportPath, marketplaceReportPath } from "./basePayment.js";

function json(schema: object) {
  return { content: { "application/json": { schema } } };
}

function failure(description: string) {
  return { description, ...json({ $ref: "#/components/schemas/ApiError" }) };
}

function schemaJson(schema: z.ZodType) {
  return z.toJSONSchema(schema, { target: "draft-07", io: "input" });
}

const verifyRequestJson = {
  ...schemaJson(verifyRequestSchema),
  allOf: [
    { oneOf: [{ required: ["targetUrl"], not: { required: ["templateId"] } }, { required: ["templateId"], not: { required: ["targetUrl"] } }] },
    { if: { required: ["reportType"] }, then: { required: ["targetUrl"], properties: { method: { const: "GET" } },
      not: { anyOf: ["claims", "parsePath", "sourceProfileId", "credentialRef", "verifierNetwork"].map(key => ({ required: [key] })) } },
      else: { oneOf: [{ required: ["claims"], not: { required: ["parsePath"] } }, { required: ["parsePath"], not: { required: ["claims"] } }] } },
    { if: { properties: { method: { const: "POST" } }, required: ["method"] }, then: { anyOf: [{ required: ["templateId"] }, { required: ["sourceProfileId"] }] } },
  ],
};

export const openApi = {
  openapi: "3.1.0",
  info: { title: productName, version: apiVersion, description: "Primus HTTPS attestations purchased with PULSE x402." },
  servers: [{ url: "/attestdns/api" }],
  paths: {
    "/healthz": { get: {
      operationId: "health", summary: "Read process and configured service readiness",
      responses: { "200": { description: "Process running, with separate readiness flags" } },
    } },
    "/catalog": { get: {
      operationId: "catalog", summary: "Read supported source templates and qualified rails",
      responses: { "200": { description: "Current capabilities", ...json({ $ref: "#/components/schemas/Catalog" }) } },
    } },
    "/verify": { post: {
      operationId: "verify", summary: "Purchase a verified domain security report",
      description: "Use reportType 'website' with a public HTTPS targetUrl for the domain report. To include a selected public JSON API result in the same report, supply claims or parsePath instead. The buyer authorizes the fee before work, and Base settlement runs after the mandatory Primus proofs verify. Reuse the exact request and idempotency key during recovery.",
      parameters: [
        { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", minLength: 16, maxLength: 128 } },
        { name: "PAYMENT-SIGNATURE", in: "header", required: false, schema: { type: "string" } },
        { name: "ATTESTDNS-QUOTE", in: "header", required: false, schema: { type: "string" }, description: "Quote identifier returned with the 402 challenge" },
        { name: "PULSE-RECOVERY-TOKEN", in: "header", required: true, schema: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$" }, description: "Buyer-generated 32-byte base64url job capability, retained across retries" },
      ],
      requestBody: { required: true, ...json({ $ref: "#/components/schemas/VerifyRequest" }) },
      responses: {
        "202": { description: "Durable job in progress. Poll with its recovery capability, then fetch the report and original Primus proofs.", headers: { "Retry-After": { schema: { type: "integer", minimum: 1 } } }, ...json({ type: "object", required: ["job", "statusUrl", "recoveryToken"], properties: { job: { $ref: "#/components/schemas/Job" }, statusUrl: { type: "string" }, recoveryToken: { type: "string" } } }) },
        "400": failure("Invalid source or claim input"),
        "402": { description: "Reviewed x402 v2 terms. PAYMENT-SIGNATURE authorizes payment.", headers: { "PAYMENT-REQUIRED": { schema: { type: "string" } }, "ATTESTDNS-QUOTE": { schema: { type: "string" } } }, ...json({ type: "object", required: ["x402Version", "accepts", "resource", "quote"], properties: { x402Version: { const: 2 }, resource: { type: "object", required: ["url"], properties: { url: { type: "string", format: "uri" } } }, accepts: { type: "array", minItems: 1, items: { $ref: "#/components/schemas/PaymentOption" } }, quote: { type: "object", required: ["id", "expiresAt", "requestHash"], properties: { id: { type: "string" }, expiresAt: { type: "string", format: "date-time" }, requestHash: { type: "string" } } } } }) },
        "409": failure("Expired, changed or conflicting request"),
        "422": failure("The data source declined, redirected, or returned unsupported data. Inspect the quoted failure and recovery action."),
        "429": { ...failure("Caller or source rate limit reached before payment"), headers: { "Retry-After": { schema: { type: "integer", minimum: 1 } } } },
        "502": failure("Source or proof validation failed before settlement"),
        "503": failure("Required capability unavailable"),
      },
    } },
    [marketplaceReportPath]: { post: {
      operationId: "purchaseMarketplaceReport", summary: "AttestDNS Verified Data Reports",
      description: "Purchase a domain security report with signed DNS results and live HTTPS observations. Agents may request selected API data in the same report. Echo accepted.extra in the x402 v2 authorized retry. A purchase settles in native Base USDC after Primus verification. Use the returned job URL and recovery token for pending work.",
      tags: ["utilities", "reports", "Primus"],
      requestBody: { required: true, content: { "application/json": {
        schema: { $ref: "#/components/schemas/VerifyRequest" },
        example: { targetUrl: "https://www.githubstatus.com/api/v2/status.json", parsePath: "$.status.description", recipient: "0x1111111111111111111111111111111111111111" },
      } } },
      responses: {
        "200": { description: "Paid domain report and original Primus proof bundle" },
        "202": { description: "Authorization accepted. Poll the returned job URL with the recovery capability." },
        "402": { description: "Exact Base USDC terms with a quote continuation in accepted.extra", headers: { "PAYMENT-REQUIRED": { schema: { type: "string" } } } },
        "422": failure("The source or claim could not be verified. Inspect the failure and any recovery action."),
        "429": { ...failure("Caller or source rate limit reached before payment"), headers: { "Retry-After": { schema: { type: "integer", minimum: 1 } } } },
        "503": failure("The source or a required service is temporarily unavailable"),
      },
    } },
    "/jobs/{id}": {
      get: { operationId: "jobStatus", summary: "Read a private durable job", security: [{ walletSession: [] }, { jobRecovery: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", pattern: "^att_[a-f0-9]{32}$" } }],
        responses: { "200": { description: "Current job stage", ...json({ type: "object", properties: { job: { $ref: "#/components/schemas/Job" } } }) }, "404": failure("Job unavailable to this caller") } },
      delete: { operationId: "cancelJob", summary: "Cancel an authorized job before settlement", security: [{ walletSession: [] }, { jobRecovery: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Cancelled or already terminal job" }, "409": failure("Settlement has begun; recover the same job") } },
    },
    "/jobs/{id}/resume": { post: { operationId: "resumeJob", summary: "Recover the same job and original authorization", security: [{ walletSession: [] }, { jobRecovery: [] }],
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "202": { description: "Same durable job queued or already complete" }, "404": failure("Job unavailable to this caller") } } },
    "/jobs/{id}/receipt": { get: { operationId: "jobReceipt", summary: "Download the original settled receipt", security: [{ walletSession: [] }, { jobRecovery: [] }],
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Original proof and confirmed payment", headers: { "PAYMENT-RESPONSE": { schema: { type: "string" } } } }, "202": { description: "Current pending job" }, "404": failure("Receipt unavailable to this caller") } } },
    "/jobs/{id}/report": { get: {
      operationId: "jobReport", summary: "Read the findings of a completed verification",
      security: [{ walletSession: [] }, { jobRecovery: [] }],
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string", pattern: "^att_[a-f0-9]{32}$" } },
        { name: "format", in: "query", schema: { type: "string", enum: ["json", "markdown"], default: "json" } },
      ],
      responses: { "200": { description: "Findings, source, observation time and payment or source evidence", content: {
        "application/json": { schema: { type: "object", required: ["reportVersion", "kind", "sourceUrl", "observedAt", "status", "summary", "findings", "evidence"],
          properties: { reportVersion: { const: "1.0.0" }, sourceUrl: { type: "string" }, observedAt: { type: "string", format: "date-time" },
            kind: { enum: ["domain", "website", "data"] }, status: { enum: ["verified", "observed", "unavailable"] },
            summary: { type: "string" }, findings: { type: "array", items: { type: "object" } },
            evidence: { type: "object", required: ["requestHash", "payment"] } } } },
        "text/markdown": { schema: { type: "string" } },
      } }, "202": { description: "Current job status" }, "404": failure("Report unavailable to this caller") },
    } },
    "/stats": { get: { operationId: "publicStats", summary: "Read aggregate completed purchases", responses: { "200": { description: "Genuine counts of completed attestations, paying wallets and source hosts" }, "503": failure("Aggregate store unavailable") } } },
    "/receipts/{id}": { get: {
      operationId: "receipt", summary: "Recover job or receipt owned by the authenticated wallet",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      security: [{ walletSession: [] }, { jobRecovery: [] }],
      responses: { "200": { description: "Authorized receipt or current job status" }, "401": failure("Authentication required"), "404": failure("Receipt unavailable to this caller") },
    } },
    "/verify/{id}/proof": { post: {
      operationId: "submitBrowserProof", summary: "Submit the original Primus result for a browser job",
      "x-attestdns-availability": "planned; requires qualified authenticated-browser source integration",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      security: [{ walletSession: [] }, { jobRecovery: [] }],
      requestBody: { required: true, ...json({ $ref: "#/components/schemas/Attestation" }) },
      responses: { "202": { description: "Proof received for independent checking and settlement" }, "400": failure("Invalid proof"), "401": failure("Job authorization required"), "409": failure("Proof does not match this job") },
    } },
    "/auth/challenge": { post: {
      operationId: "walletChallenge", summary: "Create a read-access message for the selected wallet",
      requestBody: { required: true, ...json({ type: "object", additionalProperties: false, required: ["wallet"], properties: { wallet: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" } } }) },
      responses: { "200": { description: "Single-use nonce, expiry and domain-bound message" }, "400": failure("Invalid wallet") },
    } },
    "/auth/session": { post: {
      operationId: "walletSession", summary: "Exchange wallet-signed read access for an expiring private session",
      requestBody: { required: true, ...json({ type: "object", additionalProperties: false, required: ["wallet", "nonce", "signature"], properties: { wallet: { type: "string" }, nonce: { type: "string" }, signature: { type: "string" } } }) },
      responses: { "200": { description: "Opaque session token and expiry" }, "401": failure("Invalid, reused or expired challenge") },
    } },
    "/history": { get: {
      operationId: "history", summary: "Read the connected wallet's private paginated history",
      parameters: [
        { name: "cursor", in: "query", schema: { type: "string" } },
        { name: "network", in: "query", schema: { type: "string" } },
        { name: "source", in: "query", schema: { type: "string" } },
      ],
      security: [{ walletSession: [] }],
      responses: { "200": { description: "Wallet-owned cursor page" }, "401": failure("Valid wallet session required") },
    } },
  },
  components: {
    securitySchemes: {
      walletSession: { type: "http", scheme: "bearer" },
      jobRecovery: { type: "apiKey", in: "header", name: "PULSE-RECOVERY-TOKEN" },
    },
    schemas: {
      VerifyRequest: verifyRequestJson,
      PaymentOption: schemaJson(paymentOptionSchema),
      Catalog: schemaJson(catalogSchema),
      Job: schemaJson(jobSchema),
      ApiError: schemaJson(apiErrorSchema),
      Attestation: {
        type: "object", required: ["recipient", "request", "reponseResolve", "data", "attConditions", "timestamp", "additionParams", "attestors", "signatures"],
        description: "Original Primus enterprise artifact. Retain the SDK field spelling reponseResolve and all signed fields.",
        properties: {
          recipient: { type: "string" },
          request: { type: "object", required: ["url", "method", "header", "body"], properties: { url: { type: "string" }, method: { type: "string" }, header: { type: "string" }, body: { type: "string" } } },
          reponseResolve: { type: "array", items: { type: "object", required: ["keyName", "parseType", "parsePath"], properties: { keyName: { type: "string" }, parseType: { type: "string" }, parsePath: { type: "string" } } } },
          data: { type: "string" }, attConditions: { type: "string" }, timestamp: { type: "integer", minimum: 1 },
          additionParams: { type: "string" }, attestors: { type: "array", minItems: 1, items: { type: "object", required: ["attestorAddr", "url"], properties: { attestorAddr: { type: "string" }, url: { type: "string" } } } },
          signatures: { type: "array", minItems: 1, items: { type: "string" } },
        },
      },
    },
  },
} as const;

const baseMarketplace = openApi.paths[marketplaceReportPath].post;
const bnbJob = bnbMarketplaceJobsPath + "/{id}";
export const bnbOpenApi = {
  ...openApi,
  paths: {
    ...openApi.paths,
    [bnbMarketplaceReportPath]: { post: {
      ...baseMarketplace, operationId: "purchaseBnbMarketplaceReport", summary: "AttestDNS Domain Security Report on BNB",
      description: "Purchase a domain security report with USDT on BNB Smart Chain (eip155:56) using x402 v2 exact Permit2. " +
        "Echo accepted.extra with the signed retry. AttestDNS verifies Primus DNS proofs on Base before BNB settlement. " +
        "Use the returned job URL and recovery token while the report is in progress.",
      requestBody: { required: true, content: { "application/json": {
        schema: { $ref: "#/components/schemas/VerifyRequest" },
        example: { targetUrl: "https://example.com/", reportType: "website", recipient: "0x1111111111111111111111111111111111111111" },
      } } },
      responses: { ...baseMarketplace.responses, "402": {
        ...baseMarketplace.responses["402"], description: "Exact BNB USDT terms with a quote continuation in accepted.extra",
      } },
    } },
    [bnbJob]: {
      get: { ...openApi.paths["/jobs/{id}"].get, operationId: "bnbJobStatus" },
      delete: { ...openApi.paths["/jobs/{id}"].delete, operationId: "cancelBnbJob" },
    },
    [bnbJob + "/resume"]: { post: { ...openApi.paths["/jobs/{id}/resume"].post, operationId: "resumeBnbJob" } },
    [bnbJob + "/receipt"]: { get: { ...openApi.paths["/jobs/{id}/receipt"].get, operationId: "bnbJobReceipt" } },
    [bnbJob + "/report"]: { get: { ...openApi.paths["/jobs/{id}/report"].get, operationId: "bnbJobReport" } },
  },
};
