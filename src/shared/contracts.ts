import { z } from "zod";

export const productName = "AttestDNS by PULSE x402";
export const apiVersion = "1.0.0";

export const walletAddressSchema = z.string().regex(/^0x[\da-fA-F]{40}$/).refine(
  value => !/^0x0{40}$/i.test(value), "Use a nonzero recipient address",
);

const jsonPathSchema = z.string().min(1).max(512).regex(
  /^\$(?:(?:\.[A-Za-z_][A-Za-z0-9_-]*)|(?:\[(?:0|[1-9][0-9]{0,5})\]))*$/,
  "Use an absolute field path with named properties and bounded array indexes",
);

export const sourcePreviewSchema = z.object({
  checkedAt: z.string().datetime(),
  sourceUrl: z.string().url(),
  verified: z.literal(false),
  fields: z.array(z.object({
    path: jsonPathSchema,
    label: z.string().min(1).max(512),
    type: z.enum(["text", "number", "boolean", "null"]),
    numeric: z.boolean(),
  }).strict()).max(60),
}).strict();
export type SourcePreview = z.infer<typeof sourcePreviewSchema>;
export type SourceField = SourcePreview["fields"][number];
export const websiteCheckSchema = z.object({
  url: z.string().url(),
  hostname: z.string().max(253),
  checkedAt: z.string().datetime(),
  status: z.number().int().min(100).max(599),
  responseType: z.enum(["json", "webpage", "redirect", "other"]),
  dnssec: z.enum(["secure", "insecure", "unavailable"]),
  tlsProtocol: z.string().max(24).optional(),
  certificateExpiresAt: z.string().datetime().optional(),
  certificateFingerprint: z.string().regex(/^(?:[A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2}$/).optional(),
  redirectHost: z.string().max(253).optional(),
}).strict();
export type WebsiteCheck = z.infer<typeof websiteCheckSchema>;
export const tlsVerificationFailureMessage = "The source TLS connection could not be verified.";

export const claimSchema = z.object({
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
  path: jsonPathSchema,
  operation: z.enum(["reveal", "equals", "gte"]),
  value: z.string().max(512).optional(),
  unit: z.string().min(1).max(32).optional(),
}).strict().superRefine((claim, context) => {
  if (claim.operation === "reveal" && claim.value !== undefined) {
    context.addIssue({ code: "custom", path: ["value"], message: "Reveal takes no comparison value" });
  }
  if (claim.operation !== "reveal" && claim.value === undefined) {
    context.addIssue({ code: "custom", path: ["value"], message: "Provide a comparison value" });
  }
  if (claim.operation === "gte" && !/^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,18})?$/.test(claim.value ?? "")) {
    context.addIssue({ code: "custom", path: ["value"], message: "Provide a decimal threshold" });
  }
});

export const verifyRequestSchema = z.object({
  targetUrl: z.string().min(1).max(2048).optional(),
  reportType: z.literal("website").optional(),
  templateId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/).optional(),
  sourceProfileId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/).optional(),
  method: z.enum(["GET", "POST"]).default("GET"),
  inputs: z.record(z.string(), z.string().max(2048)).default({}),
  parsePath: jsonPathSchema.optional(),
  claims: z.array(claimSchema).min(1).max(16).optional(),
  recipient: walletAddressSchema,
  verifierNetwork: z.string().regex(/^eip155:[1-9]\d{0,14}$/).optional(),
  credentialRef: z.string().regex(/^grant_[A-Za-z0-9_-]{16,128}$/).optional(),
}).strict().superRefine((request, context) => {
  if (Boolean(request.targetUrl) === Boolean(request.templateId)) {
    context.addIssue({ code: "custom", path: ["targetUrl"], message: "Choose exactly one HTTPS URL or registered template" });
  }
  if (request.reportType === "website") {
    if (!request.targetUrl || request.method !== "GET" || request.claims || request.parsePath || request.sourceProfileId ||
      request.templateId || request.credentialRef || request.verifierNetwork || Object.keys(request.inputs).length) {
      context.addIssue({ code: "custom", path: ["reportType"], message: "Use a public HTTPS address and recipient for a website report" });
    }
  } else if (Boolean(request.parsePath) === Boolean(request.claims)) {
    context.addIssue({ code: "custom", path: ["claims"], message: "Provide claims or a single parsePath" });
  }
  const names = request.claims?.map(claim => claim.name) ?? [];
  if (new Set(names).size !== names.length) {
    context.addIssue({ code: "custom", path: ["claims"], message: "Claim names must be unique" });
  }
  if (request.method === "POST" && !request.templateId && !request.sourceProfileId) {
    context.addIssue({ code: "custom", path: ["method"], message: "POST requires a registered read-only source profile" });
  }
  if (request.credentialRef && !request.templateId) {
    context.addIssue({ code: "custom", path: ["credentialRef"], message: "Credentials require a registered template" });
  }
  if (Object.keys(request.inputs).length > 32) {
    context.addIssue({ code: "custom", path: ["inputs"], message: "Use at most 32 template inputs" });
  }
});

export type VerifyRequest = z.infer<typeof verifyRequestSchema>;
export type Claim = z.infer<typeof claimSchema>;

export function requestedClaims(request: VerifyRequest): Claim[] {
  if (request.reportType === "website") return [];
  return request.claims ?? [{ name: "value", path: request.parsePath!, operation: "reveal" }];
}

export const paymentOptionSchema = z.object({
  scheme: z.literal("exact"),
  network: z.string().regex(/^eip155:[1-9]\d{0,14}$/),
  asset: walletAddressSchema,
  amount: z.string().regex(/^[1-9]\d{0,29}$/),
  payTo: walletAddressSchema,
  maxTimeoutSeconds: z.number().int().positive(),
  extra: z.record(z.string(), z.unknown()).optional(),
}).strict();

export const catalogSchema = z.object({
  apiVersion: z.literal(apiVersion),
  product: z.literal(productName),
  templates: z.array(z.object({
    id: z.string(), name: z.string(), sourceOrigin: z.string().url(),
    authentication: z.enum(["public", "browser", "agent"]),
    fields: z.array(z.string()), available: z.boolean(), reason: z.string().optional(),
  }).strict()),
  paymentNetworks: z.array(z.string()),
  verifierNetworks: z.array(z.string()),
  operations: z.array(z.enum(["reveal", "equals", "gte"])),
  dynamicUrlsAvailable: z.boolean(),
}).strict();

export type Catalog = z.infer<typeof catalogSchema>;

export const jobStages = [
  "awaiting_payment", "payment_authorized", "awaiting_source_login", "checking", "proving",
  "verifying", "settling", "reconciling", "completed", "failed", "cancelled",
] as const;

export const jobSchema = z.object({
  id: z.string().regex(/^att_[a-f0-9]{32}$/),
  stage: z.enum(jobStages),
  sourceHost: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  retryable: z.boolean(),
  paymentState: z.enum(["not_requested", "authorized", "settled", "unknown"]).optional(),
  error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean().optional() }).strict().optional(),
  reportType: z.enum(["website", "data", "domain"]).optional(),
  reportStatus: z.enum(["observed", "verified", "unavailable"]).optional(),
  reportUrl: z.string().optional(),
  pollUrl: z.string().optional(),
  receiptUrl: z.string().optional(),
}).strict();

export const quoteRecoverySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("review_website_report") }).strict(),
  z.object({ action: z.literal("review_redirect"), targetUrl: z.string().url().max(2048) }).strict(),
  z.object({ action: z.literal("retry_quote"), retryAfterSeconds: z.number().int().positive().max(86400).optional() }).strict(),
]);
export type QuoteRecovery = z.infer<typeof quoteRecoverySchema>;

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(), message: z.string(), requestId: z.string(), retryable: z.boolean(),
    paymentState: z.enum(["not_requested", "authorized", "settled", "unknown"]),
    upstreamStatus: z.number().int().min(100).max(599).optional(),
    recovery: quoteRecoverySchema.optional(),
    fields: z.array(z.object({ path: z.string(), message: z.string() }).strict()).optional(),
  }).strict(),
}).strict();
