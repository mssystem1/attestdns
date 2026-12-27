import { isIP } from "node:net";
import { z } from "zod";
import type { DnsAnswer, ResolveSource } from "./sourcePolicy.js";
import { filteredDnsEndpoint } from "../shared/domainProof.js";

export const sourceDnsEndpoint = filteredDnsEndpoint;
export class SourceDnsError extends Error {
  constructor(readonly code: "unavailable" | "blocked" | "timeout" | "cancelled") {
    super("Source DNS check " + code + "."); this.name = "SourceDnsError";
  }
}
const recordSchema = z.object({
  name: z.string().min(1).max(254), type: z.number().int().min(0).max(65_535),
  TTL: z.number().int().min(0).max(4_294_967_295), data: z.string().max(4096),
});
const responseSchema = z.object({
  Status: z.number().int().min(0).max(15), TC: z.literal(false), AD: z.boolean(), CD: z.literal(false),
  Question: z.array(z.object({ name: z.string().min(1).max(254), type: z.number().int() })).length(1),
  Answer: z.array(recordSchema).max(256).default([]),
});
type ResponseData = z.infer<typeof responseSchema>;
const unavailable = () => new SourceDnsError("unavailable");

function recordName(input: string): string {
  const name = input.replace(/\.$/, "").toLowerCase();
  if (!name || name.length > 253 || !name.split(".").every(label => /^[a-z0-9_-]{1,63}$/.test(label))) throw unavailable();
  return name;
}

/** Only answers on the queried name's CNAME chain contribute addresses or lifetimes. */
function addresses(data: ResponseData, hostname: string, family: 4 | 6): DnsAnswer["addresses"][number][] {
  const aliases = new Map<string, { target: string; ttl: number }>();
  for (const record of data.Answer) {
    if (record.type !== 5) continue;
    const owner = recordName(record.name);
    const target = recordName(record.data);
    const existing = aliases.get(owner);
    if (existing && existing.target !== target) throw unavailable();
    aliases.set(owner, { target, ttl: Math.min(existing?.ttl ?? Infinity, record.TTL) });
  }
  const chain = new Set<string>();
  let current = hostname;
  let aliasTtl = Infinity;
  while (true) {
    if (chain.has(current) || chain.size >= 16) throw unavailable();
    chain.add(current);
    const alias = aliases.get(current);
    if (!alias) break;
    aliasTtl = Math.min(aliasTtl, alias.ttl);
    current = alias.target;
  }
  const result: DnsAnswer["addresses"][number][] = [];
  for (const record of data.Answer) {
    if (record.type !== 1 && record.type !== 28) continue;
    if (record.type !== (family === 4 ? 1 : 28) || recordName(record.name) !== current || isIP(record.data) !== family) throw unavailable();
    if (record.data === "0.0.0.0" || record.data === "::") throw new SourceDnsError("blocked");
    result.push({ address: record.data, family, ttl: Math.min(record.TTL, aliasTtl) });
  }
  return result;
}

/** Keyless hostname-only screening. This supplies no guarantee about Primus's remote connection. */
export function createSourceDnsResolver(options: {
  fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number; now?: () => number;
} = {}): ResolveSource {
  const timeoutMs = options.timeoutMs ?? 3_000;
  const maxBytes = options.maxBytes ?? 65_536;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000 ||
    !Number.isSafeInteger(maxBytes) || maxBytes < 512 || maxBytes > 262_144) throw new Error("Invalid source DNS budget");
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  return async (hostname, signal) => {
    if (isIP(hostname) || hostname.length > 253 || !hostname.includes(".") ||
      !hostname.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw unavailable();
    const controller = new AbortController();
    const cancel = () => controller.abort(new SourceDnsError("cancelled"));
    if (signal.aborted) cancel();
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => controller.abort(new SourceDnsError("timeout")), timeoutMs);
    let onAbort: (() => void) | undefined;

    async function query(family: 4 | 6) {
      controller.signal.throwIfAborted();
      const startedAt = now();
      const url = new URL(sourceDnsEndpoint);
      url.searchParams.set("name", hostname);
      url.searchParams.set("type", family === 4 ? "A" : "AAAA");
      url.searchParams.set("cd", "0");
      url.searchParams.set("do", "1");
      const response = await fetcher(url, { method: "GET", headers: { Accept: "application/dns-json" },
        redirect: "error", credentials: "omit", cache: "no-store", signal: controller.signal });
      const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      const length = response.headers.get("content-length");
      if (!response.ok || !["application/dns-json", "application/json"].includes(mime ?? "") ||
        (length !== null && (!/^[0-9]+$/.test(length) || Number(length) > maxBytes))) {
        await response.body?.cancel().catch(() => undefined); throw unavailable();
      }
      const reader = response.body?.getReader();
      if (!reader) throw unavailable();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          controller.signal.throwIfAborted();
          const item = await reader.read();
          if (item.done) break;
          size += item.value.byteLength;
          if (size > maxBytes || chunks.length >= 2048) throw unavailable();
          chunks.push(item.value);
        }
        const data = responseSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))));
        if (recordName(data.Question[0].name) !== hostname || data.Question[0].type !== (family === 4 ? 1 : 28) ||
          (data.Status !== 0 && data.Status !== 3) || (data.Status === 3 && data.Answer.length)) throw unavailable();
        return { data, startedAt, addresses: addresses(data, hostname, family) };
      } catch (error) { await reader.cancel().catch(() => undefined); throw error; }
      finally { reader.releaseLock(); }
    }
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(controller.signal.reason);
        controller.signal.addEventListener("abort", onAbort, { once: true });
        if (controller.signal.aborted) onAbort();
      });
      const result = await Promise.race([Promise.all([query(4), query(6)]), cancelled]);
      if (result.some(item => item.data.Status === 3) || !result.some(item => item.addresses.length)) throw unavailable();
      const completedAt = now();
      const resolved = result.flatMap(item => item.addresses.map(address => ({ ...address,
        ttl: Math.max(0, Math.floor(address.ttl - Math.max(0, completedAt - item.startedAt) / 1000)),
      })));
      if (resolved.length > 64) throw unavailable();
      return { addresses: resolved, dnssec: result.every(item => item.data.AD) ? "secure" : "insecure", malwareFilter: "cloudflare" };
    } catch (error) {
      const reason = controller.signal.aborted ? controller.signal.reason : error;
      const failure = reason instanceof SourceDnsError ? reason : unavailable();
      if (!controller.signal.aborted) controller.abort(failure);
      throw failure;
    } finally {
      clearTimeout(timer);
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
      signal.removeEventListener("abort", cancel);
    }
  };
}
