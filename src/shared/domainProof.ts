import { z } from "zod";
import { verifyRequestSchema, type Claim, type VerifyRequest } from "./contracts.js";

export const filteredDnsEndpoint = "https://security.cloudflare-dns.com/dns-query";
export const dnsResponseMediaType = "application/dns-json";
export const dnsProofClaim = { name: "dnsAnswer", path: "$", operation: "reveal" } as const;
export const dnsRecordTypes = ["A", "AAAA"] as const;
type RecordType = (typeof dnsRecordTypes)[number];
type DnsQuery = { hostname: string; type: RecordType };

const domainName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function domainProofRequest(hostname: string, type: RecordType, recipient: string): VerifyRequest {
  const url = new URL(filteredDnsEndpoint);
  url.search = new URLSearchParams({ name: hostname, type, cd: "0", do: "1" }).toString();
  return verifyRequestSchema.parse({ targetUrl: url.href, recipient, claims: [dnsProofClaim] });
}

/** The structured reveal is reserved for this exact public resolver query. */
export function domainProofQuery(source: string, claims: readonly Readonly<Claim>[]): DnsQuery | undefined {
  if (claims.length !== 1 || claims[0]?.name !== dnsProofClaim.name || claims[0].path !== "$" ||
    claims[0].operation !== "reveal") return;
  let url: URL;
  try { url = new URL(source); } catch { return; }
  if (url.origin + url.pathname !== filteredDnsEndpoint || url.username || url.password || url.hash) return;
  const hostname = url.searchParams.get("name") ?? "";
  const type = url.searchParams.get("type");
  if (!domainName.test(hostname) || hostname.length > 253 || (type !== "A" && type !== "AAAA") ||
    url.searchParams.get("cd") !== "0" || url.searchParams.get("do") !== "1" ||
    [...url.searchParams.keys()].length !== 4) return;
  return { hostname, type };
}

const dnsResponse = z.object({
  Status: z.number().int().min(0).max(15), TC: z.literal(false), AD: z.boolean(), CD: z.literal(false),
  Question: z.array(z.object({ name: z.string().min(1).max(254), type: z.number().int() })).length(1),
  Answer: z.array(z.object({ type: z.number().int(), data: z.string().max(1024) })).max(64).default([]),
});

export function readDnsProofResponse(body: unknown, query: DnsQuery) {
  const result = dnsResponse.parse(body);
  const type = query.type === "A" ? 1 : 28;
  if (result.Question[0]!.name.toLowerCase().replace(/\.$/, "") !== query.hostname || result.Question[0]!.type !== type) {
    throw new Error("DNS proof answered a different question");
  }
  const addresses = result.Answer.filter(record => record.type === type).map(record => record.data);
  return { hostname: query.hostname, type: query.type, status: result.Status, authenticated: result.AD, addresses,
    blocked: addresses.some(value => value === "0.0.0.0" || value === "::") };
}

export function readSignedDnsResponse(proof: { request: { url: string }; data: string }) {
  const query = domainProofQuery(proof.request.url, [dnsProofClaim]);
  if (!query) throw new Error("Unrecognized DNS proof source");
  const data = z.object({ dnsAnswer: z.string().max(4096) }).strict().parse(JSON.parse(proof.data));
  return readDnsProofResponse(JSON.parse(data.dnsAnswer), query);
}
