import { request } from "node:https";
import { isIP } from "node:net";
import { sourcePreviewSchema, type Claim, type SourceField, type SourcePreview } from "../shared/contracts.js";
import { fieldLabel } from "../shared/report.js";
import { HttpResponseGuard, defaultHttpResponseLimits } from "./httpResponseGuard.js";
import { ProofExecutionError } from "./publicProofProtocol.js";
import { SourcePolicyError, type PreparedSource } from "./sourcePolicy.js";
import { validateSelectedClaimTypes } from "./selectedClaimTypes.js";

export type InspectSource = (source: PreparedSource, claims?: readonly Claim[]) => Promise<SourcePreview>;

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

function readResponse(source: PreparedSource, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const call = request(new URL(source.url), previewRequestOptions(source, signal), response => {
      const fail = (error: SourcePolicyError) => {
        reject(error);
        response.destroy();
        call.destroy();
      };
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) return fail(new SourcePolicyError("source_redirect_rejected", 422));
      if (status === 401 || status === 403) return fail(new SourcePolicyError("source_access_unavailable", 422));
      if (status !== 200) return fail(new SourcePolicyError("source_http_failed", 422));
      const contentType = String(response.headers["content-type"] ?? "");
      if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) {
        return fail(new SourcePolicyError("source_response_type", 422));
      }
      if (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") {
        return fail(new SourcePolicyError("source_response_encoding", 422));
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
        else resolve(Buffer.concat(chunks));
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
export function createSourceInspector(): InspectSource {
  let active = 0;
  const activeSources = new Map<string, number>();
  return async (source, claims) => {
    if (source.method !== "GET" || source.templateId || source.profileId || source.credentialRef) {
      throw new ProofExecutionError("proof_source_flow_required");
    }
    const count = activeSources.get(source.hostname) ?? 0;
    if (active >= 8 || count >= 2) throw new SourcePolicyError("source_busy", 429);
    active++;
    activeSources.set(source.hostname, count + 1);
    const signal = AbortSignal.timeout(8000);
    try {
      const bytes = await readResponse(source, signal);
      const guard = new HttpResponseGuard();
      guard.push(Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + bytes.length + "\r\n\r\n"));
      guard.push(bytes);
      let fields: SourceField[] = [];
      guard.finish(body => {
        if (claims) validateSelectedClaimTypes(body, claims);
        fields = listFields(body);
      });
      if (!fields.length && !claims) throw new SourcePolicyError("source_no_fields", 422);
      return sourcePreviewSchema.parse({ checkedAt: new Date().toISOString(), sourceUrl: source.url, fields, verified: false });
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
  };
}