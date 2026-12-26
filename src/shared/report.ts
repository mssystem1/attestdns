export interface ReportInput {
  id: string;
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
  payment: { transaction: string; amount: string; network: string };
}

export function fieldLabel(path: string) {
  if (path === "$") return "Value";
  const words = path.slice(1).replace(/^\./, "").replace(/\[(\d+)\]/g, " [$1]")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").replace(/\./g, " / ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function verificationReport(receipt: ReportInput) {
  const source = receipt.proof.request as { url?: string } | undefined;
  const sourceUrl = source?.url ?? receipt.request.targetUrl ?? "";
  const findings = receipt.claims.map(claim => {
    const requested = receipt.request.claims?.find(item => item.name === claim.name);
    const path = requested?.path ?? receipt.request.parsePath ?? "$";
    const label = fieldLabel(path);
    let result = "The source reported " + JSON.stringify(claim.value ?? "") + ".";
    let outcome: "observed" | "matched" | "met_minimum" = "observed";
    if (claim.operation === "equals") {
      result = "The source value matches " + JSON.stringify(requested?.value ?? "") + ".";
      outcome = "matched";
    } else if (claim.operation === "gte") {
      result = "The source value met the minimum of " + (requested?.value ?? "the requested amount") + ".";
      outcome = "met_minimum";
    }
    return {
      key: claim.name, label, path, outcome, result, operation: claim.operation,
      value: claim.operation === "reveal" ? claim.value : null,
      expected: requested?.value ?? null, requestedUnit: requested?.unit ?? null,
      exactValueHidden: claim.operation === "gte",
    };
  });
  const proofTime = typeof receipt.proof.timestamp === "number" ? new Date(receipt.proof.timestamp) : null;
  return {
    reportVersion: "1.0.0", id: receipt.id, title: "Verified data report", sourceUrl,
    observedAt: proofTime && Number.isFinite(proofTime.getTime()) ? proofTime.toISOString() : receipt.completedAt,
    completedAt: receipt.completedAt, status: receipt.verification.valid ? "verified" : "unverified",
    summary: findings.length === 1 ? findings[0]!.label + ": " + findings[0]!.result
      : findings.length + " findings verified against the source response.",
    findings,
    evidence: {
      requestHash: receipt.requestHash, verification: receipt.verification, payment: receipt.payment,
      receiptPath: "/attestdns/api/jobs/" + receipt.id + "/receipt",
    },
    scope: "This report records what the source returned at the time shown. Use the original proof to verify those findings independently.",
  };
}
export type VerificationReport = ReturnType<typeof verificationReport>;

export function reportMarkdown(report: VerificationReport) {
  const escape = (value: string) => value.replace(/[\\*{}\[\]<>#|!]/g, "\\$&").replace(/[\r\n]+/g, " ");
  return [
    "# " + report.title, "", "Report ID " + escape(report.id), "Source " + escape(report.sourceUrl),
    "Observed " + report.observedAt, "", "## Findings", "",
    ...report.findings.map(item => "- **" + escape(item.label) + "**. " + escape(item.result) +
      (item.exactValueHidden ? " The exact value is private." : "") + " Field " + escape(item.path) + "."),
    "", "## Evidence", "",
    "Primus verifier " + escape(report.evidence.verification.verifier) + " on " + escape(report.evidence.verification.network),
    "Verification block " + escape(report.evidence.verification.blockNumber),
    "Payment transaction " + escape(report.evidence.payment.transaction),
    "Request hash " + escape(report.evidence.requestHash), "", report.scope, "",
  ].join("\n");
}