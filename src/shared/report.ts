import { tlsVerificationFailureMessage, type WebsiteCheck } from "./contracts.js";
import { readSignedDnsResponse } from "./domainProof.js";

export const dataReports = [
  { id: "github", title: "GitHub service status", detail: "Record the status message GitHub published.",
    url: "https://www.githubstatus.com/api/v2/status.json", label: "GitHub service status", path: "$.status.description" },
  { id: "okx", title: "OKX server time", detail: "Record the UTC time returned by OKX.",
    url: "https://www.okx.com/api/v5/public/time", label: "OKX server time (UTC)", path: "$.data[0].ts" },
  { id: "sample", title: "PULSE sample data", detail: "Try the workflow with a sample service status.",
    url: "https://www.ai-pulse.tech/attestdns/example-data.json", label: "Sample service status", path: "$.status" },
] as const;

export type DataReportId = (typeof dataReports)[number]["id"];
export interface ReportPayment { transaction: string; amount: string; network: string; blockNumber?: string }
export const findingStatusLabels = {
  issue: "Issue found",
  attention: "Needs attention",
  unknown: "Unknown",
  ok: "OK",
  no_record: "No record",
  observed: "Observed",
} as const;
export type FindingStatus = keyof typeof findingStatusLabels;

export interface ReportFinding {
  key: string;
  label: string;
  result: string;
  value?: string | null;
  path?: string;
  outcome: "observed" | "matched" | "met_minimum" | "unavailable";
  assessment?: FindingStatus;
  operation?: string;
  expected?: string | null;
  requestedUnit?: string | null;
  exactValueHidden?: boolean;
}
export interface VerificationReport {
  reportVersion: string;
  id: string;
  kind: "website" | "data" | "domain";
  title: string;
  sourceUrl: string;
  observedAt: string;
  completedAt: string;
  status: "verified" | "unverified" | "observed" | "unavailable";
  summary: string;
  findings: ReportFinding[];
  evidence: { requestHash: string; verification?: ReportInput["verification"]; payment: ReportPayment;
    receiptPath?: string; website?: WebsiteCheck; errorCode?: string };
  scope: string;
}

export interface ReportInput {
  id: string;
  receiptPath?: string;
  requestHash: string;
  completedAt: string;
  request: {
    targetUrl?: string;
    claims?: Array<{ name: string; path: string; operation: string; value?: string; unit?: string }>;
    parsePath?: string;
  };
  proof: { timestamp?: unknown; request?: unknown };
  claims: Array<{ name: string; operation: string; value?: string; assertion?: string }>;
  verification: { network: string; verifier: string; blockNumber: string; valid: boolean };
  payment: ReportPayment;
  domain?: {
    dnsProofs: Array<{ proof: { request: { url: string }; data: string; timestamp: number }; requestHash: string; verification: ReportInput["verification"] }>;
    website?: WebsiteCheck;
    connectionError?: string;
  };
}

function httpFindingStatus(status: number): FindingStatus {
  if (status === 401 || status === 403 || status === 429 || (status >= 300 && status < 400)) return "attention";
  if (status >= 400) return "issue";
  return status >= 200 ? "ok" : "unknown";
}

export function findingStatus(report: VerificationReport, finding: ReportFinding): FindingStatus {
  if (report.status === "unverified") return "unknown";
  if (finding.assessment) return finding.assessment;
  if (finding.outcome === "unavailable") {
    return report.evidence.errorCode === "proof_source_tls_failed" ? "issue" : "unknown";
  }
  const website = report.evidence.website;
  if (report.kind === "website" && website) {
    switch (finding.key) {
      case "dns_filter":
      case "https":
      case "expiry":
        return "ok";
      case "dnssec":
        return website.dnssec === "secure" ? "ok" : website.dnssec === "insecure" ? "attention" : "unknown";
      case "response":
        return httpFindingStatus(website.status);
    }
  }
  return finding.outcome === "observed" ? "observed" : "ok";
}

export function fieldLabel(path: string) {
  if (path === "$") return "Value";
  const words = path.slice(1).replace(/^\./, "").replace(/\[(\d+)\]/g, " [$1]")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").replace(/\./g, " / ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function verificationReport(receipt: ReportInput): VerificationReport {
  const source = receipt.proof.request as { url?: string } | undefined;
  const sourceUrl = source?.url ?? receipt.request.targetUrl ?? "";
  const dataClaims = receipt.domain && !receipt.request.claims?.length && !receipt.request.parsePath ? [] : receipt.claims;
  const findings: ReportFinding[] = dataClaims.map(claim => {
    const requested = receipt.request.claims?.find(item => item.name === claim.name);
    const path = requested?.path ?? receipt.request.parsePath ?? "$";
    const preset = dataReports.find(item => item.url === sourceUrl && item.path === path);
    const label = preset?.label ?? fieldLabel(path);
    let displayed = claim.value;
    if (preset?.id === "okx" && claim.operation === "reveal" && /^\d{13}$/.test(claim.value ?? "")) {
      displayed = new Date(Number(claim.value)).toISOString().replace("T", " ").replace("Z", " UTC");
    }
    let result = "The source reported " + JSON.stringify(displayed ?? "") + ".";
    let outcome: ReportFinding["outcome"] = "observed";
    if (claim.operation === "equals") {
      result = "The source value matches " + JSON.stringify(requested?.value ?? "") + ".";
      outcome = "matched";
    } else if (claim.operation === "gte") {
      result = "The source value met the minimum of " + (requested?.value ?? "the requested amount") + ".";
      outcome = "met_minimum";
    }
    return {
      key: claim.name, label, path, outcome, result, operation: claim.operation,
      value: claim.operation === "reveal" ? displayed : null,
      expected: requested?.value ?? null, requestedUnit: requested?.unit ?? null,
      exactValueHidden: claim.operation === "gte",
    };
  });
  const proofTime = typeof receipt.proof.timestamp === "number" ? new Date(receipt.proof.timestamp) : null;
  if (receipt.domain) {
    const lookups = receipt.domain.dnsProofs.map(({ proof }) => readSignedDnsResponse(proof));
    const blocked = lookups.some(lookup => lookup.blocked);
    const lookupsComplete = lookups.length === 2 && !blocked && lookups.every(lookup => lookup.status === 0);
    const resolved = lookupsComplete && lookups.some(lookup => lookup.addresses.length);
    const dnssec = lookupsComplete && lookups.every(lookup => lookup.authenticated);
    const verdict = blocked ? "Cloudflare returned a malware or phishing block."
      : resolved ? "Cloudflare’s malware and phishing filter returned no block."
        : "The DNS filter result was inconclusive because the resolver did not return usable address records.";
    findings.unshift(
      { key: "threat_screen", label: "Malware and phishing", outcome: blocked || resolved ? "observed" : "unavailable",
        assessment: blocked ? "issue" : resolved ? "ok" : "unknown", result: verdict },
      { key: "dnssec", label: "DNSSEC authentication", outcome: "observed",
        assessment: !lookupsComplete ? "unknown" : dnssec ? "ok" : "attention",
        result: !lookupsComplete ? "The resolver did not return enough evidence to check DNSSEC for both lookups."
          : dnssec ? "Authenticated. Cloudflare validated the DNS lookups with DNSSEC."
          : "Unverified. Cloudflare did not authenticate both DNS lookups with DNSSEC." },
      ...lookups.map((lookup): ReportFinding => {
        const family = lookup.type === "A" ? "IPv4" : "IPv6";
        const finding = { key: "dns_" + lookup.type, label: "DNS " + family, outcome: "observed" as const };
        if (lookup.blocked) {
          return { ...finding, assessment: "issue", result: "Cloudflare returned a blocking address for this DNS lookup." };
        }
        if (lookup.status !== 0) {
          return { ...finding, assessment: "issue", result: "The resolver reported a DNS lookup error (code " + lookup.status + ")." };
        }
        if (lookup.addresses.length === 0) {
          return { ...finding, assessment: "no_record", result: "The resolver returned no " + family + " address." };
        }
        return { ...finding, assessment: "ok", result: lookup.addresses.join(", ") };
      }),
    );
    const { website, connectionError } = receipt.domain;
    if (website) {
      findings.push(
        { key: "https", label: "HTTPS certificate · AttestDNS observation", outcome: "observed", assessment: "ok",
          result: "The server presented a valid certificate for " + website.hostname +
            (website.certificateExpiresAt ? " that expires on " + website.certificateExpiresAt.slice(0, 10) + " (UTC)." : ".") },
        { key: "http", label: "HTTP response · AttestDNS observation", outcome: "observed", assessment: httpFindingStatus(website.status),
          result: websiteResponse(website.status, website.responseType) + " (HTTP " + website.status + ")" +
            (website.redirectHost ? " to " + website.redirectHost : "") + "." },
      );
    } else {
      findings.push(
        { key: "https", label: "HTTPS connection · AttestDNS observation", outcome: "unavailable",
          assessment: connectionError === tlsVerificationFailureMessage ? "issue" : "unknown",
          result: connectionError ?? "The HTTPS connection could not be observed." },
        { key: "http", label: "HTTP response · AttestDNS observation", outcome: "unavailable",
          assessment: "unknown", result: "No HTTP response was available for this check." },
      );
    }
    const timestamp = Math.max(...receipt.domain.dnsProofs.map(({ proof }) => proof.timestamp));
    return {
      reportVersion: "1.0.0", id: receipt.id, kind: "domain", title: "Domain security report", sourceUrl: receipt.request.targetUrl ?? "",
      observedAt: new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp).toISOString(), completedAt: receipt.completedAt,
      status: receipt.verification.valid ? "verified" : "unverified", summary: verdict, findings,
      evidence: { requestHash: receipt.requestHash, verification: receipt.verification, payment: receipt.payment, website,
        receiptPath: receipt.receiptPath ?? "/attestdns/api/jobs/" + receipt.id + "/receipt" },
      scope: "Primus attests the DNS provider’s replies and any selected API data, and the Base verifier checks their signatures. HTTPS and HTTP findings record AttestDNS’s direct observations. A domain can pass these checks and still host a scam.",
    };
  }
  return {
    reportVersion: "1.0.0", id: receipt.id, kind: "data", title: receipt.verification.valid ? "Verified data report" : "Data verification report", sourceUrl,
    observedAt: proofTime && Number.isFinite(proofTime.getTime()) ? proofTime.toISOString() : receipt.completedAt,
    completedAt: receipt.completedAt, status: receipt.verification.valid ? "verified" : "unverified",
    summary: findings.length === 1 ? findings[0]!.label + ": " + findings[0]!.result
      : findings.length + " findings verified against the source response.",
    findings,
    evidence: {
      requestHash: receipt.requestHash, verification: receipt.verification, payment: receipt.payment,
      receiptPath: receipt.receiptPath ?? "/attestdns/api/jobs/" + receipt.id + "/receipt",
    },
    scope: "This report records what the source returned at the time shown. Use the original proof to verify those findings independently.",
  };
}
export function websiteResponse(status: number, format: WebsiteCheck["responseType"]) {
  if (format === "redirect") return "The server returned a redirect";
  if (status === 401 || status === 403) return "The server denied access from AttestDNS";
  if (status >= 400) return "The server returned an error";
  if (format === "webpage") return "The server returned a webpage";
  if (format === "json") return "The server returned a JSON response";
  return "The server responded";
}

export function connectionReport(input: { id: string; kind: "website" | "data"; sourceUrl: string; completedAt: string;
  requestHash: string; payment: ReportPayment; website?: WebsiteCheck; malwareFilter?: "cloudflare";
  error?: { code: string; message: string } }): VerificationReport {
  const { website, error, kind, completedAt } = input;
  const findings: ReportFinding[] = [];
  if (website) {
    findings.push({ key: "dns_filter", label: "Malware and phishing screen",
      outcome: input.malwareFilter ? "observed" : "unavailable",
      result: input.malwareFilter === "cloudflare" ? "Cloudflare’s DNS filter did not block this hostname at the time of the lookup."
        : "This report has no saved DNS filter result." });
    findings.push({ key: "dnssec", label: "DNSSEC authentication", outcome: "observed", result: website.dnssec === "secure"
      ? "Authenticated. The resolver validated the DNS answer using DNSSEC."
      : website.dnssec === "insecure"
        ? "Unverified. The resolver did not authenticate the DNS answer with DNSSEC."
        : "DNSSEC status was unavailable for this check." });
    findings.push({ key: "https", label: "HTTPS certificate", outcome: "observed",
      result: "A valid certificate was presented for " + website.hostname + (website.tlsProtocol ? " over " + website.tlsProtocol : "") + "." });
    findings.push({ key: "response", label: "Website response", outcome: "observed",
      result: websiteResponse(website.status, website.responseType) + " (HTTP " + website.status + ")" +
        (website.redirectHost ? " to " + website.redirectHost : "") + "." });
    if (website.certificateExpiresAt) findings.push({ key: "expiry", label: "Certificate expiry", outcome: "observed",
      result: "The observed certificate expires on " + website.certificateExpiresAt.slice(0, 10) + " (UTC)." });
  } else {
    findings.push({ key: "source", label: kind === "website" ? "Connection check" : "Data verification", outcome: "unavailable",
      result: error?.message ?? "The source check could not be completed." });
  }
  return {
    reportVersion: "1.0.0", id: input.id, kind, sourceUrl: website?.url ?? input.sourceUrl,
    title: kind === "website" ? "Website connection report" : "Data verification report",
    observedAt: website?.checkedAt ?? completedAt, completedAt, status: website ? "observed" : "unavailable", findings,
    summary: website ? websiteResponse(website.status, website.responseType) + " (HTTP " + website.status + ")." : findings[0]!.result,
    evidence: { requestHash: input.requestHash, payment: input.payment, website, errorCode: error?.code },
    scope: website ? "These observations apply to the exact hostname and time shown. DNSSEC covers the DNS answer, and HTTPS covers the server certificate and connection. A site can pass both checks and still host a scam."
      : "The report records the check outcome and the confirmed payment. Source evidence is available when the check succeeds.",
  };
}

export function reportMarkdown(report: VerificationReport) {
  const escape = (value: string) => value.replace(/[\\*{}\[\]<>#|!]/g, "\\$&").replace(/[\r\n]+/g, " ");
  return [
    "# " + report.title, "", "Report ID " + escape(report.id), "Source " + escape(report.sourceUrl),
    "Observed " + report.observedAt, "", "## Findings", "",
    ...report.findings.map(item => "- **" + escape(item.label) + "** — " + findingStatusLabels[findingStatus(report, item)] + ". " + escape(item.result) +
      (item.exactValueHidden ? " The exact value is private." : "") + (item.path ? " Field " + escape(item.path) + "." : "")),
    "", "## Evidence", "",
    ...(report.evidence.verification ? ["Primus verifier " + escape(report.evidence.verification.verifier) + " on " + escape(report.evidence.verification.network),
      "Verification block " + escape(report.evidence.verification.blockNumber)] : []),
    ...(report.evidence.website?.certificateFingerprint ? ["Certificate SHA-256 " + escape(report.evidence.website.certificateFingerprint)] : []),
    ...(report.evidence.errorCode ? ["Check outcome " + escape(report.evidence.errorCode)] : []),
    "Payment transaction " + escape(report.evidence.payment.transaction),
    "Request hash " + escape(report.evidence.requestHash), "", report.scope, "",
  ].join("\n");
}
