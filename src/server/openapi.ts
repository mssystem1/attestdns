import { zodToJsonSchema } from "zod-to-json-schema";
import {
  apiErrorSchema, apiVersion, catalogSchema, jobSchema, paymentOptionSchema,
  productName, verifyRequestSchema,
} from "../shared/contracts.js";

function json(schema: object) {
  return { content: { "application/json": { schema } } };
}

function failure(description: string) {
  return { description, ...json({ $ref: "#/components/schemas/ApiError" }) };
}

const verifyRequestJson = {
  ...zodToJsonSchema(verifyRequestSchema, { target: "jsonSchema7" }),
  allOf: [
    { oneOf: [{ required: ["targetUrl"], not: { required: ["templateId"] } }, { required: ["templateId"], not: { required: ["targetUrl"] } }] },
    { oneOf: [{ required: ["claims"], not: { required: ["parsePath"] } }, { required: ["parsePath"], not: { required: ["claims"] } }] },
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
      operationId: "verify", summary: "Review and purchase an HTTPS claim",
      description: "Choose targetUrl or templateId. Provide claims or parsePath. POST needs a registered read-only source. Reuse the idempotency key and exact request when authorizing or recovering a purchase. Source validation occurs before a quote and before execution.",
      parameters: [
        { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", minLength: 16, maxLength: 128 } },
        { name: "PAYMENT-SIGNATURE", in: "header", required: false, schema: { type: "string" } },
        { name: "ATTESTDNS-QUOTE", in: "header", required: false, schema: { type: "string" }, description: "Quote identifier returned with the 402 challenge" },
      ],
      requestBody: { required: true, ...json({ $ref: "#/components/schemas/VerifyRequest" }) },
      responses: {
        "200": { description: "Saved completed receipt with original attestation", headers: { "PAYMENT-RESPONSE": { schema: { type: "string" } } } },
        "202": { description: "Durable job in progress. Poll with its recovery capability.", headers: { "Retry-After": { schema: { type: "integer", minimum: 1 } } }, ...json({ type: "object", required: ["job", "statusUrl", "recoveryToken"], properties: { job: { $ref: "#/components/schemas/Job" }, statusUrl: { type: "string" }, recoveryToken: { type: "string" } } }) },
        "400": failure("Invalid source or claim input"),
        "402": { description: "Reviewed x402 v2 terms. PAYMENT-SIGNATURE authorizes payment.", headers: { "PAYMENT-REQUIRED": { schema: { type: "string" } }, "ATTESTDNS-QUOTE": { schema: { type: "string" } } }, ...json({ type: "object", required: ["x402Version", "accepts", "resource", "quote"], properties: { x402Version: { const: 2 }, resource: { type: "object", required: ["url"], properties: { url: { type: "string", format: "uri" } } }, accepts: { type: "array", minItems: 1, items: { $ref: "#/components/schemas/PaymentOption" } }, quote: { type: "object", required: ["id", "expiresAt", "requestHash"], properties: { id: { type: "string" }, expiresAt: { type: "string", format: "date-time" }, requestHash: { type: "string" } } } } }) },
        "409": failure("Expired, changed or conflicting request"),
        "422": failure("Unsupported source or attested operation"),
        "429": failure("Caller or source concurrency/rate budget exceeded"),
        "502": failure("Source or proof validation failed before settlement"),
        "503": failure("Required capability unavailable"),
      },
    } },
    "/receipts/{id}": { get: {
      operationId: "receipt", summary: "Recover job or receipt owned by the authenticated wallet",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      security: [{ walletSession: [] }, { jobRecovery: [] }],
      responses: { "200": { description: "Authorized receipt or current job status" }, "401": failure("Authentication required"), "404": failure("Receipt unavailable to this caller") },
    } },
    "/verify/{id}/proof": { post: {
      operationId: "submitBrowserProof", summary: "Submit the original Primus result for a browser job",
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
      PaymentOption: zodToJsonSchema(paymentOptionSchema, { target: "jsonSchema7" }),
      Catalog: zodToJsonSchema(catalogSchema, { target: "jsonSchema7" }),
      Job: zodToJsonSchema(jobSchema, { target: "jsonSchema7" }),
      ApiError: zodToJsonSchema(apiErrorSchema, { target: "jsonSchema7" }),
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
