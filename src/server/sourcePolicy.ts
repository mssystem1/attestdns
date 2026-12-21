import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import ipaddr from "ipaddr.js";
import type { z } from "zod";
import { requestedClaims, type Claim, type VerifyRequest } from "../shared/contracts.js";

export const sourcePolicyVersion = "attestdns-https-v2";

const messages = {
  source_invalid_url: "Use an unambiguous HTTPS URL on port 443 without credentials or a fragment.",
  source_forbidden_destination: "This source resolves to a destination the service cannot access.",
  source_credentials_in_url: "Use a registered source connector for credentials.",
  source_dns_failed: "The source domain could not be resolved safely. Try again later.",
  source_dnssec_failed: "The source requires a valid DNSSEC response from a validating resolver.",
  source_profile_required: "This request requires an approved read-only source profile.",
  source_template_unavailable: "This source template is unavailable.",
  source_suspended: "This source is temporarily suspended.",
  source_invalid_inputs: "Review the inputs allowed by this source profile.",
  source_timeout: "The source validation deadline was exceeded.",
  source_cancelled: "Source validation was cancelled.",
  source_busy: "Source validation is busy. Try again shortly.",
  source_transport_unqualified: "The Primus connection policy for this source is awaiting qualification.",
  source_response_invalid: "The source returned an incomplete or unsupported HTTP response.",
  source_redirect_rejected: "This source redirected the request. Use an approved source destination.",
  source_http_failed: "The source did not return a successful data response.",
  source_response_too_large: "The source response exceeds the configured size limit.",
  source_response_encoding: "The source must return an uncompressed response.",
  source_response_type: "The source must return a supported JSON response.",
  source_json_invalid: "The source response is not unambiguous UTF-8 JSON.",
  source_json_complexity: "The source JSON exceeds the configured parsing limits.",
} as const;

export class SourcePolicyError extends Error {
  readonly retryable: boolean;
  constructor(readonly code: keyof typeof messages, readonly status = 422) {
    super(messages[code]);
    this.name = "SourcePolicyError";
    this.retryable = ["source_dns_failed", "source_timeout", "source_busy", "source_transport_unqualified"].includes(code);
  }
}

export interface DnsAnswer {
  addresses: ReadonlyArray<{ address: string; family: 4 | 6; ttl: number }>;
  dnssec: "secure" | "insecure" | "bogus" | "unavailable";
}
export type ResolveSource = (hostname: string, signal: AbortSignal) => Promise<DnsAnswer>;

/** Node's resolver supplies addresses and TTLs, but does not expose authenticated DNSSEC status. */
export const resolveSource: ResolveSource = async (hostname, signal) => {
  const resolver = new Resolver({ timeout: 1_000, tries: 2 });
  const cancel = () => resolver.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    const answers = await Promise.allSettled([
      resolver.resolve4(hostname, { ttl: true }),
      resolver.resolve6(hostname, { ttl: true }),
    ]);
    const addresses: DnsAnswer["addresses"][number][] = [];
    for (const [index, result] of answers.entries()) {
      if (result.status === "rejected") {
        const code = (result.reason as { code?: string })?.code;
        if (code !== "ENODATA" && code !== "ENOTFOUND") throw new SourcePolicyError("source_dns_failed", 502);
        continue;
      }
      addresses.push(...result.value.map(answer => ({ ...answer, family: (index === 0 ? 4 : 6) as 4 | 6 })));
    }
    return { addresses, dnssec: "unavailable" };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
};

export function isPublicDestination(address: string): boolean {
  if (!isIP(address) || address.includes("%")) return false;
  const parsed = ipaddr.parse(address);
  if (parsed.range() !== "unicast") return false;
  if (parsed.kind() === "ipv6") {
    // Only currently allocated global-unicast space. Reject mapped/translation/tunnel addresses.
    const v6 = parsed as ipaddr.IPv6;
    if (!v6.match(ipaddr.IPv6.parse("2000::"), 3)) return false;
    if (v6.match(ipaddr.IPv6.parse("3fff::"), 20)) return false; // RFC 9637 documentation.
  }
  return true;
}

export function canonicalSourceUrl(input: string): URL {
  const invalid = () => new SourcePolicyError("source_invalid_url", 400);
  if (input.length > 2048 || /[\u0000-\u0020\u007f\\#]/.test(input) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(input) || !/^https:\/\//i.test(input)) throw invalid();
  const authority = /^https:\/\/([^/?#]+)/i.exec(input)?.[1];
  if (!authority || /[@%]/.test(authority)) throw invalid();
  let url: URL;
  try { url = new URL(input); } catch { throw invalid(); }
  if (url.protocol !== "https:" || url.username || url.password || url.port) throw invalid();
  const rawHost = authority.startsWith("[") ? /^\[([^\]]+)\](?::443)?$/.exec(authority)?.[1] :
    /^([^:]+)(?::443)?$/.exec(authority)?.[1];
  if (!rawHost) throw invalid();
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    // WHATWG accepts hexadecimal, octal and shortened IPv4 forms. This policy does not.
    if (isIP(host) === 4 && rawHost !== host) throw invalid();
    if (!isPublicDestination(host)) throw new SourcePolicyError("source_forbidden_destination");
  } else {
    const asciiHost = domainToASCII(rawHost).toLowerCase();
    if (asciiHost !== host || host.endsWith(".") || host.length > 253 ||
      !host.includes(".") || !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      /(?:^|\.)(?:localhost|local|internal|invalid|test|onion|home\.arpa)$/.test(host)) throw invalid();
  }
  const rawPath = input.slice(input.indexOf(authority) + authority.length).split("?")[0]!;
  if (rawPath.split("/").some(part => /^(?:\.|%2e){1,2}$/i.test(part))) throw invalid();
  for (const name of url.searchParams.keys()) {
    if (/(?:^|[_-])(?:api[_-]?key|access[_-]?token|auth(?:orization)?|password|secret|cookie|signature|credential|token)(?:$|[_-])/i.test(name)) {
      throw new SourcePolicyError("source_credentials_in_url", 400);
    }
  }
  return url;
}

export interface SourceProfile {
  readonly id: string;
  readonly revision: string;
  readonly templateId?: string;
  readonly origin: string;
  readonly method: "GET" | "POST";
  readonly readOnly: true;
  readonly inputs: z.ZodType<Record<string, string>>;
  readonly resolveUrl: (inputs: Readonly<Record<string, string>>) => string;
  readonly allowsUrl: (url: URL) => boolean;
  readonly body?: (inputs: Readonly<Record<string, string>>) => string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly requireDnssec?: boolean;
  /** Suspends the source origin for direct URLs and profile aliases as well. */
  readonly suspended?: boolean;
}

export interface AppliedSourceRule {
  readonly id: string;
  readonly revision: string;
  readonly requireDnssec: boolean;
}

export interface PreparedSource {
  readonly policyVersion: typeof sourcePolicyVersion;
  readonly requestHash: string;
  readonly url: string;
  readonly hostname: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly claims: ReadonlyArray<Readonly<Claim>>;
  readonly recipient: string;
  readonly verifierNetwork?: string;
  readonly templateId?: string;
  readonly profileId?: string;
  readonly profileRevision?: string;
  readonly sourceRules: ReadonlyArray<Readonly<AppliedSourceRule>>;
  readonly credentialRef?: string;
  readonly addresses: DnsAnswer["addresses"];
  readonly dnssec: DnsAnswer["dnssec"];
  readonly validatedAt: number;
  readonly destinationExpiresAt: number;
  readonly redirectPolicy: "reject";
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  const object = value as Record<string, unknown>;
  return "{" + Object.keys(object).filter(key => object[key] !== undefined).sort()
    .map(key => JSON.stringify(key) + ":" + stableJson(object[key])).join(",") + "}";
}

export interface SourcePolicyOptions {
  resolve?: ResolveSource;
  profiles?: ReadonlyArray<SourceProfile>;
  now?: () => number;
  timeoutMs?: number;
  maxConcurrent?: number;
}

/** This gate validates before quoting. An execution transport must additionally pin the actual connection. */
export class SourcePolicy {
  private active = 0;
  private readonly options: Required<Pick<SourcePolicyOptions, "resolve" | "now" | "timeoutMs" | "maxConcurrent">>;
  private readonly profiles: ReadonlyArray<SourceProfile>;
  private readonly profileOrigins: ReadonlyMap<SourceProfile, string>;

  constructor(options: SourcePolicyOptions = {}) {
    this.options = { resolve: options.resolve ?? resolveSource, now: options.now ?? Date.now,
      timeoutMs: options.timeoutMs ?? 4_000, maxConcurrent: options.maxConcurrent ?? 16 };
    if (!Number.isSafeInteger(this.options.maxConcurrent) || this.options.maxConcurrent < 1 ||
      !Number.isSafeInteger(this.options.timeoutMs) || this.options.timeoutMs < 1) throw new Error("Invalid source validation budget");
    this.profiles = Object.freeze([...(options.profiles ?? [])]);
    this.profileOrigins = new Map(this.profiles.map(profile => {
      try {
        const origin = canonicalSourceUrl(profile.origin);
        if (origin.pathname !== "/" || origin.search) throw new Error();
        return [profile, origin.origin] as const;
      } catch { throw new Error("Use a valid HTTPS origin for each registered source profile."); }
    }));
    const keys = this.profiles.map(profile => profile.id);
    const templates = this.profiles.flatMap(profile => profile.templateId ? [profile.templateId] : []);
    if (new Set(keys).size !== keys.length || new Set(templates).size !== templates.length) throw new Error("Duplicate source profile");
  }

  async prepare(request: VerifyRequest, signal?: AbortSignal): Promise<PreparedSource> {
    if (signal?.aborted) throw new SourcePolicyError("source_cancelled", 499);
    if (this.active >= this.options.maxConcurrent) throw new SourcePolicyError("source_busy", 429);
    this.active++;
    const controller = new AbortController();
    const cancel = () => controller.abort(new SourcePolicyError("source_cancelled", 499));
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => controller.abort(new SourcePolicyError("source_timeout", 504)), this.options.timeoutMs);
    let onAbort: (() => void) | undefined;
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(controller.signal.reason);
        controller.signal.addEventListener("abort", onAbort, { once: true });
      });
      return await Promise.race([this.prepareRequest(request, controller.signal), cancelled]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
      this.active--;
    }
  }

  private async prepareRequest(request: VerifyRequest, signal: AbortSignal): Promise<PreparedSource> {
    const profile = request.templateId
      ? this.profiles.find(item => item.templateId === request.templateId)
      : this.profiles.find(item => item.id === request.sourceProfileId);
    if (request.templateId && !profile) throw new SourcePolicyError("source_template_unavailable");
    if (request.sourceProfileId && (!profile || profile.id !== request.sourceProfileId)) throw new SourcePolicyError("source_profile_required");
    if (profile?.suspended) throw new SourcePolicyError("source_suspended", 503);
    if ((request.method === "POST" && !profile) || (profile && (profile.method !== request.method || profile.readOnly !== true))) {
      throw new SourcePolicyError("source_profile_required");
    }
    const parsedInputs = profile?.inputs.safeParse(request.inputs);
    if ((parsedInputs && !parsedInputs.success) || (!profile && Object.keys(request.inputs).length > 0)) {
      throw new SourcePolicyError("source_invalid_inputs", 400);
    }
    const inputs = Object.freeze(parsedInputs?.success ? parsedInputs.data : {});
    const url = canonicalSourceUrl(request.targetUrl ?? profile!.resolveUrl(inputs));
    if (profile && (url.origin !== this.profileOrigins.get(profile) || !profile.allowsUrl(url))) throw new SourcePolicyError("source_profile_required");
    // Source suspension and DNS authenticity concern the origin, including encoded/alternate paths.
    const activeSourceRules = () => {
      const applicable = this.profiles.filter(item => this.profileOrigins.get(item) === url.origin);
      if (applicable.some(item => item.suspended)) throw new SourcePolicyError("source_suspended", 503);
      return applicable;
    };
    activeSourceRules();
    const headers: Record<string, string> = { accept: "application/json", "accept-encoding": "identity" };
    for (const [name, value] of Object.entries(profile?.headers ?? {})) {
      const key = name.toLowerCase();
      // Credential headers are inserted exclusively by scoped grants, after owner/source authorization.
      if (!["accept", "content-type", "user-agent"].includes(key) || /[^\u0020-\u007e]/.test(value) || value.length > 512) {
        throw new SourcePolicyError("source_profile_required");
      }
      headers[key] = value;
    }
    headers["accept-encoding"] = "identity";
    const body = request.method === "POST" ? profile!.body?.(inputs) ?? "" : "";
    if (Buffer.byteLength(body, "utf8") > 16_384) throw new SourcePolicyError("source_invalid_inputs", 400);
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    let answer: DnsAnswer;
    try {
      answer = isIP(hostname) ? { addresses: [{ address: hostname, family: isIP(hostname) as 4 | 6, ttl: 30 }], dnssec: "unavailable" }
        : await this.options.resolve(hostname, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SourcePolicyError) throw error;
      throw new SourcePolicyError("source_dns_failed", 502);
    }
    signal.throwIfAborted();
    // A source may have been suspended while the asynchronous resolver was running.
    const applicable = activeSourceRules();
    if (!answer.addresses.length || answer.addresses.length > 64) throw new SourcePolicyError("source_dns_failed", 502);
    for (const item of answer.addresses) {
      if (isIP(item.address) !== item.family || !isPublicDestination(item.address)) throw new SourcePolicyError("source_forbidden_destination");
      if (!Number.isFinite(item.ttl) || item.ttl < 0) throw new SourcePolicyError("source_dns_failed", 502);
    }
    if (answer.dnssec === "bogus" || (applicable.some(item => item.requireDnssec) && answer.dnssec !== "secure")) {
      throw new SourcePolicyError("source_dnssec_failed", 502);
    }
    const sourceRules = Object.freeze(applicable.map(item => Object.freeze({
      id: item.id, revision: item.revision, requireDnssec: item.requireDnssec === true,
    })).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    const claims = Object.freeze(requestedClaims(request).map(claim => Object.freeze({ ...claim })));
    const binding = {
      policyVersion: sourcePolicyVersion, url: url.href, method: request.method, headers, body, claims,
      recipient: request.recipient.toLowerCase(), verifierNetwork: request.verifierNetwork,
      templateId: request.templateId, profileId: profile?.id, profileRevision: profile?.revision,
      sourceRules,
      credentialRef: request.credentialRef, redirectPolicy: "reject" as const,
    } as const;
    const validatedAt = this.options.now();
    return Object.freeze({ ...binding, headers: Object.freeze(headers), hostname, claims,
      requestHash: createHash("sha256").update(stableJson(binding)).digest("hex"),
      addresses: Object.freeze(answer.addresses.map(item => Object.freeze({ ...item }))), dnssec: answer.dnssec,
      validatedAt, destinationExpiresAt: validatedAt + Math.min(30, ...answer.addresses.map(item => item.ttl)) * 1000,
    });
  }
}
