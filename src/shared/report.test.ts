import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { tlsVerificationFailureMessage, type WebsiteCheck } from "./contracts.js";
import { domainProofRequest } from "./domainProof.js";
import { connectionReport, findingStatus, verificationReport, reportMarkdown, type ReportInput, type VerificationReport } from "./report.js";

const source = "https://example.com/";
const timestamp = 1_798_000_000_000;
const checkedAt = new Date(timestamp).toISOString();
const recipient = "0x" + "1".repeat(40);
const verification = { network: "eip155:8453", verifier: "0x" + "2".repeat(40), blockNumber: "1", valid: true };
const payment = { network: "eip155:8453", transaction: "0x" + "3".repeat(64), amount: "10000" };
const requestHash = "4".repeat(64);
const id = "att_" + "5".repeat(32);
const website: WebsiteCheck = { url: source, hostname: "example.com", checkedAt, status: 200, responseType: "webpage", dnssec: "secure" };
type Domain = NonNullable<ReportInput["domain"]>;

function dnsProof(type: "A" | "AAAA", address?: string, authenticated = true, status = 0) {
  const rrType = type === "A" ? 1 : 28;
  const dnsAnswer = JSON.stringify({ Status: status, TC: false, AD: authenticated, CD: false,
    Question: [{ name: "example.com.", type: rrType }], Answer: address ? [{ type: rrType, data: address }] : [] });
  return { requestHash, verification, proof: { timestamp, request: { url: domainProofRequest("example.com", type, recipient).targetUrl! },
    data: JSON.stringify({ dnsAnswer }) } };
}

function domainReport(domain: Domain) {
  return verificationReport({ id, requestHash, completedAt: checkedAt, request: { targetUrl: source },
    proof: domain.dnsProofs[0]!.proof, claims: [], verification, payment, domain });
}

function statuses(report: VerificationReport) {
  return Object.fromEntries(report.findings.map(finding => [finding.key, findingStatus(report, finding)]));
}

test("existing paid results produce readable reports without changing or exposing the original proof", () => {
  const original = JSON.parse(readFileSync(new URL("../../docs/evidence/browser-base-x402.json", import.meta.url), "utf8")).receipt;
  const before = JSON.stringify(original); const report = verificationReport(original);
  assert.equal(report.status, "verified"); assert.equal(report.findings[0]!.expected, "READY");
  assert.match(report.summary, /matches "READY"/); assert.equal(report.findings[0]!.outcome, "matched");
  assert.equal(report.findings[0]!.exactValueHidden, false);
  assert.equal(report.findings[0]!.value, null); assert.match(reportMarkdown(report), /## Findings/);
  assert.equal(JSON.stringify(original), before);
});

test("a missing IPv6 record is neutral and a denied page does not fail its valid certificate", () => {
  const report = domainReport({
    dnsProofs: [dnsProof("A", "93.184.215.14", false), dnsProof("AAAA", undefined, false)],
    website: { ...website, status: 403 },
  });
  assert.equal(report.status, "verified");
  assert.deepEqual(statuses(report), { threat_screen: "ok", dnssec: "attention", dns_A: "ok", dns_AAAA: "no_record",
    https: "ok", http: "attention" });
  assert.match(reportMarkdown(report), /DNS IPv6\*\* — No record\. The resolver returned no IPv6 address\./);
});

test("a DNS block and a TLS verification failure report specific issues", () => {
  const blocked = domainReport({ dnsProofs: [dnsProof("A", "0.0.0.0", false), dnsProof("AAAA", "::", false)] });
  assert.deepEqual(statuses(blocked), { threat_screen: "issue", dnssec: "unknown", dns_A: "issue", dns_AAAA: "issue",
    https: "unknown", http: "unknown" });

  const untrustedConnection = domainReport({ dnsProofs: [dnsProof("A", "93.184.215.14"), dnsProof("AAAA")],
    connectionError: tlsVerificationFailureMessage });
  assert.equal(statuses(untrustedConnection).https, "issue");
  assert.equal(statuses(untrustedConnection).dnssec, "ok");
});

test("a resolver error makes the DNSSEC and screening results unknown and a server error remains an issue", () => {
  const report = domainReport({ dnsProofs: [dnsProof("A", undefined, false, 2), dnsProof("AAAA", "2606:4700::1111")],
    website: { ...website, status: 503 } });
  assert.deepEqual(statuses(report), { threat_screen: "unknown", dnssec: "unknown", dns_A: "issue", dns_AAAA: "ok",
    https: "ok", http: "issue" });
});

test("archived connection reports are assessed from their saved evidence without adding report fields", () => {
  const report = connectionReport({ id, kind: "website", sourceUrl: source, completedAt: checkedAt, requestHash, payment,
    website: { ...website, status: 302, responseType: "redirect", dnssec: "unavailable" } });
  assert.deepEqual(statuses(report), { dns_filter: "unknown", dnssec: "unknown", https: "ok", response: "attention" });
  assert.ok(report.findings.every(finding => !Object.hasOwn(finding, "assessment")));
});
