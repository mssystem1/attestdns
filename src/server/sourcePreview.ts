import { request } from "node:https";
import { isIP } from "node:net";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { TLSSocket } from "node:tls";
import { sourcePreviewSchema, websiteCheckSchema, type Claim, type QuoteRecovery, type SourceField, type SourcePreview, type WebsiteCheck } from "../shared/contracts.js";
import { fieldLabel } from "../shared/report.js";
import { HttpResponseGuard, defaultHttpResponseLimits } from "./httpResponseGuard.js";
import { ProofExecutionError } from "./publicProofProtocol.js";
import { canonicalSourceUrl, SourcePolicyError, type PreparedSource } from "./sourcePolicy.js";
import { validateSelectedClaimTypes } from "./selectedClaimTypes.js";

export type InspectSource = (source: PreparedSource, claims?: readonly Claim[]) => Promise<SourcePreview>;
export type ObserveWebsite = (source: PreparedSource) => Promise<WebsiteCheck>;

export function previewRequestOptions(source: PreparedSource, signal: AbortSignal) {
  const address = source.addresses.find(item => item.family === 4) ?? source.addresses[0];
  if (!address || source.destinationExpiresAt <= Date.now()) throw new SourcePolicyError("source_dns_failed", 502);
  return {
    method: "GET", headers: { ...source.headers }, signal, agent: false as const,
    maxHeaderSize: defaultHttpResponseLimits.maxHeaderBytes,
    rejectUnauthorized: true,
    servername: isIP(source.hostname) ? undefined : source.hostname,
    family: address.family,
    lookup: (_name: string, _options: unknown, callback: (error: Error | null, address: string, family: number) => void) => {
      callback(null, address.address, address.family);
    },
  };
}

function redirectDestination(sourceUrl: string, location: string | undefined) {
  if (!location || location.length > 2048 || /[\u0000-\u0020\u007f\\#]/.test(location)) return;
  try { return canonicalSourceUrl(new URL(location, sourceUrl).href); } catch { /* Unsupported destination. */ }
}

function retryAfterSeconds(header: string | undefined, now = Date.now()) {
  if (!header || header.length > 100) return;
  const delay = /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - now) / 1000);
  return Number.isSafeInteger(delay) && delay > 0 && delay <= 86400 ? delay : undefined;
}

export function dataQuoteRefusal(sourceUrl: string, website: Pick<WebsiteCheck, "status" | "responseType">,
  headers: Pick<IncomingHttpHeaders, "location" | "retry-after" | "content-encoding" | "content-length">): SourcePolicyError | undefined {
  const upstreamStatus = website.status;
  const refuse = (code: SourcePolicyError["code"], status = 422, recovery: QuoteRecovery = { action: "review_website_report" }) =>
    new SourcePolicyError(code, status, { upstreamStatus, recovery });
  if (website.responseType === "redirect") {
    const destination = redirectDestination(sourceUrl, headers.location);
    // Keep this a fresh buyer decision. Only suggest a clean destination on the original origin.
    const recovery = destination && destination.origin === new URL(sourceUrl).origin && destination.href !== sourceUrl &&
      !destination.search && /^[a-z0-9._/-]{1,256}$/i.test(destination.pathname)
      ? { action: "review_redirect" as const, targetUrl: destination.href } : undefined;
    return refuse("source_redirect_rejected", 422, recovery);
  }
  if (upstreamStatus === 401 || upstreamStatus === 403) return refuse("source_access_unavailable");
  if (upstreamStatus === 429 || upstreamStatus === 408 || upstreamStatus >= 500) {
    return refuse(upstreamStatus === 429 ? "source_rate_limited" : "source_temporarily_unavailable",
      upstreamStatus === 429 ? 429 : 503, { action: "retry_quote", retryAfterSeconds: retryAfterSeconds(headers["retry-after"]) });
  }
  if (upstreamStatus !== 200) return refuse("source_http_failed");
  if (website.responseType !== "json") return refuse("source_response_type");
  if (headers["content-encoding"] && headers["content-encoding"] !== "identity") return refuse("source_response_encoding");
  if (Number(headers["content-length"]) > defaultHttpResponseLimits.maxBodyBytes) return refuse("source_response_too_large");
}

function describeConnection(source: PreparedSource, response: IncomingMessage): WebsiteCheck {
  const socket = response.socket as TLSSocket;
  if (!socket.authorized) throw new ProofExecutionError("proof_source_tls_failed");
  const status = response.statusCode ?? 0;
  const type = String(response.headers["content-type"] ?? "");
  const json = /^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(type);
  const redirected = status >= 300 && status < 400;
  const responseType: WebsiteCheck["responseType"] = redirected ? "redirect" : json ? "json" : /^text\/html(?:\s*;|$)/i.test(type) ? "webpage" : "other";
  const redirectHost = redirected ? redirectDestination(source.url, response.headers.location)?.hostname : undefined;
  const certificate = socket.getPeerCertificate();
  const expiry = Date.parse(certificate.valid_to ?? "");
  return websiteCheckSchema.parse({ url: source.url, hostname: source.hostname, checkedAt: new Date().toISOString(),
    status, responseType, dnssec: source.dnssec, tlsProtocol: socket.getProtocol() ?? undefined,
    certificateExpiresAt: Number.isFinite(expiry) ? new Date(expiry).toISOString() : undefined,
    certificateFingerprint: certificate.fingerprint256, redirectHost });
}

interface InspectedResponse {
  website: WebsiteCheck;
  bytes?: Buffer;
  refusal?: SourcePolicyError;
}

function readResponse(source: PreparedSource, signal: AbortSignal, headersOnly: boolean): Promise<InspectedResponse> {
  return new Promise((resolve, reject) => {
    const call = request(new URL(source.url), previewRequestOptions(source, signal), response => {
      const fail = (error: SourcePolicyError) => {
        reject(error);
        response.destroy();
        call.destroy();
      };
      let website: WebsiteCheck;
      try { website = describeConnection(source, response); } catch (error) {
        reject(error); response.destroy(); call.destroy(); return;
      }
      if (headersOnly) {
        resolve({ website });
        response.destroy();
        call.destroy();
        return;
      }
      const refusal = dataQuoteRefusal(source.url, website, response.headers);
      if (refusal) {
        resolve({ website, refusal });
        response.destroy();
        call.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > defaultHttpResponseLimits.maxBodyBytes) {
          fail(new SourcePolicyError("source_response_too_large", 422));
          return;
        }
        chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => {
        if (!response.complete) reject(new SourcePolicyError("source_response_invalid", 502));
        else resolve({ website, bytes: Buffer.concat(chunks) });
      });
    });
    call.on("error", reject);
    call.end();
  });
}

function listFields(body: unknown): SourceField[] {
  const fields: SourceField[] = [];
  function visit(value: unknown, path: string, depth: number) {
    if (fields.length >= 60 || path.length > 512 || depth > 8) return;
    if (value === null || typeof value !== "object") {
      let type: SourceField["type"] = "text";
      if (value === null) type = "null";
      else if (typeof value === "number" || typeof value === "boolean") type = typeof value as "number" | "boolean";
      const numeric = type === "number" || (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value));
      fields.push({ path, label: fieldLabel(path), type, numeric });
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (fields.length >= 60) break;
      if (Array.isArray(value)) {
        if (/^(?:0|[1-9]\d{0,5})$/.test(key)) visit(child, path + "[" + key + "]", depth + 1);
      } else if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) visit(child, path + "." + key, depth + 1);
    }
  }
  visit(body, "$", 0);
  return fields;
}

/** Free application preflight. The later Primus response must pass its own guard. */
export function createSourceInspector(): InspectSource & { observe: ObserveWebsite } {
  let active = 0;
  const activeSources = new Map<string, number>();
  async function inspect(source: PreparedSource, claims?: readonly Claim[], headersOnly = false) {
    if (source.method !== "GET" || source.templateId || source.profileId || source.credentialRef) {
      throw new ProofExecutionError("proof_source_flow_required");
    }
    const count = activeSources.get(source.hostname) ?? 0;
    if (active >= 8 || count >= 2) throw new SourcePolicyError("source_busy", 429);
    active++;
    activeSources.set(source.hostname, count + 1);
    const signal = AbortSignal.timeout(8000);
    try {
      const response = await readResponse(source, signal, headersOnly);
      if (!response.bytes) return { website: response.website, refusal: response.refusal };
      const bytes = response.bytes;
      const guard = new HttpResponseGuard();
      guard.push(Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + bytes.length + "\r\n\r\n"));
      guard.push(bytes);
      let fields: SourceField[] = [];
      guard.finish(body => {
        if (claims) validateSelectedClaimTypes(body, claims);
        fields = listFields(body);
      });
      if (!fields.length && !claims) return { website: response.website, refusal: new SourcePolicyError("source_no_fields", 422) };
      const preview = sourcePreviewSchema.parse({ checkedAt: response.website.checkedAt, sourceUrl: source.url, fields, verified: false });
      return { website: response.website, preview };
    } catch (error) {
      if (error instanceof SourcePolicyError || error instanceof ProofExecutionError) throw error;
      if (signal.aborted) throw new SourcePolicyError("source_timeout", 504);
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code && /^(?:ERR_TLS_|CERT_|UNABLE_TO_VERIFY_|SELF_SIGNED_|DEPTH_ZERO_)/.test(code)) {
        throw new ProofExecutionError("proof_source_tls_failed");
      }
      throw new SourcePolicyError("source_connection_failed", 502);
    } finally {
      active--;
      const remaining = (activeSources.get(source.hostname) ?? 1) - 1;
      if (remaining) activeSources.set(source.hostname, remaining);
      else activeSources.delete(source.hostname);
    }
  }
  const data: InspectSource = async (source, claims) => {
    const result = await inspect(source, claims);
    if (!result.preview) throw result.refusal ?? new SourcePolicyError("source_response_invalid", 502);
    return result.preview;
  };
  const observe: ObserveWebsite = async source => (await inspect(source, undefined, true)).website;
  return Object.assign(data, { observe });
}
