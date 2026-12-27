import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { shortAddr } from "../pulse/wallet";
import { SwapPanel } from "../pulse/SwapPanel";
import { findingStatus, findingStatusLabels, type FindingStatus } from "../shared/report";
import { apiBase, usdc, type UiJob } from "./api";
import { useAttestDNS } from "./useAttestDNS";
import "../pulse/styles.css";
import "./styles.css";

type Model = ReturnType<typeof useAttestDNS>;
const labels: Record<string, string> = {
  payment_authorized: "Payment authorized",
  settling: "Confirming payment on Base",
  reconciling: "Checking payment confirmation",
  checking: "Checking the website",
  proving: "Collecting signed evidence with Primus",
  verifying: "Checking the Primus proof with the Base verifier",
  completed: "Report ready",
  failed: "Stopped before payment",
  cancelled: "Cancelled before payment",
};
const terminal = ["completed", "failed", "cancelled"];
const findingStatusOrder = Object.keys(findingStatusLabels) as FindingStatus[];
const findingStatusHelp: Record<FindingStatus, string> = {
  issue: "The check found a problem, such as a DNS block or a failed HTTP response.",
  attention: "Review a limitation, such as a DNS reply without authentication, a redirect, or access refusal.",
  unknown: "There was too little evidence to complete the check.",
  ok: "The individual check passed at the recorded time.",
  no_record: "The DNS lookup returned no address of this type. A domain can use just one IP version.",
  observed: "The report records a value for your review.",
};
function statusLabel(job: UiJob) {
  if (job.reportStatus === "verified") return "Primus proof verified";
  if (job.reportStatus === "observed") return "Connection observed";
  if (job.reportStatus === "unavailable") return "Report ready · Check unavailable";
  return labels[job.stage] ?? job.stage;
}

function SourceForm({ m }: { m: Model }) {
  return <form className="attest-card attest-form" onSubmit={event => { event.preventDefault(); void m.reviewReport(); }}>
    <h2 id="report-form-title" tabIndex={-1}>Enter your source</h2>
    <fieldset disabled={Boolean(m.busy || m.active)}>
      <label htmlFor="source">Website or API address</label>
      <input id="source" type="text" inputMode="url" required value={m.url} onChange={event => m.changeSource(event.target.value)}
        placeholder="https://example.com" autoComplete="off" spellCheck={false}
        aria-describedby={m.sourceError ? "source-help source-error" : "source-help"}
        aria-invalid={m.sourceError ? true : undefined}/>
      <p id="source-help" className="attest-help">Enter a domain or a full HTTPS address. The report checks the hostname and records how that address responds.</p>
      {m.sourceError && <div className="attest-form-error">
        <p id="source-error" role="alert">{m.sourceError.message}</p>
        <p>No payment was requested.</p>
      </div>}
      <button className="attest-primary attest-price-button" type="submit"
        disabled={!m.available || !m.url.trim() || m.retrySeconds > 0}>
        {m.retrySeconds > 0 ? "Retry in " + m.retrySeconds + "s" : m.busy === "Preparing your price" ? m.busy + "…"
          : m.wallet ? "Review price →" : "Connect wallet to review →"}
      </button>
    </fieldset>
  </form>;
}

function ReportReview({ m }: { m: Model }) {
  const review = m.review;
  const expired = review && review.expiresAt <= m.clock;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (review) heading.current?.focus(); }, [review?.quoteId]);
  return <aside className="attest-card attest-review-card" aria-labelledby="review-title">
    <h2 id="review-title" ref={heading} tabIndex={-1}>{review ? "Confirm your report" : "What your report includes"}</h2>
    <div className="attest-preview-sheet">
      <span className="attest-preview-title">Domain security report</span>
      <ul>
        <li>Cloudflare’s malware and phishing screen and DNSSEC status{m.sourceHost ? <> for <strong>{m.sourceHost}</strong></> : ""}.</li>
        <li>Primus proofs of the IPv4 and IPv6 DNS replies, verified on Base.</li>
        <li>The observed HTTPS certificate and HTTP response for the address.</li>
      </ul>
      <div className="attest-preview-evidence">Downloadable findings and proofs · Saved in wallet history</div>
    </div>
    {review ? <>
      <dl className="attest-details">
        <dt>Source</dt><dd>{review.request.targetUrl}</dd>
        <dt>Wallet</dt><dd title={review.request.recipient}>{shortAddr(review.request.recipient)}</dd>
      </dl>
      <div className="attest-price"><span>One report on Base</span><strong>{usdc(review.terms.amount)} <small>USDC</small></strong></div>
      <p className="attest-help">Approve the payment in your wallet. AttestDNS settles the fee once the Primus proofs pass the Base verifier.</p>
      {expired ? <button type="button" className="attest-primary" onClick={() => void m.reviewReport()} disabled={Boolean(m.busy)}>Refresh price</button>
        : <button type="button" className="attest-primary" disabled={Boolean(m.busy || m.balanceLoading)} onClick={() => void m.pay()}>
          {m.busy || (m.balanceLoading ? "Checking Base balance…" : m.enough ? "Pay " + usdc(review.terms.amount) + " USDC & create report →" : "Fund Base USDC →")}
        </button>}
      <p className="attest-quote-time">{expired ? "This price expired." : "Price valid for " + Math.max(0, Math.ceil((review.expiresAt - m.clock) / 1000)) + "s"}</p>
    </> : <p className="attest-help attest-review-note">Review the Base USDC fee, approve payment, then open the completed report here or in History.</p>}
    <a className="attest-api-link" href={apiBase + "/openapi.json"} target="_blank" rel="noreferrer">Agent API ↗</a>
  </aside>;
}

function ReportPanel({ m }: { m: Model }) {
  const job = m.job;
  if (!job) return null;
  const receipt = m.receipt?.id === job.id ? m.receipt : null;
  const report = m.report?.id === job.id ? m.report : null;
  const findings = report?.findings.map(finding => ({ finding, status: findingStatus(report, finding) })) ?? [];
  const counts = new Map<FindingStatus, number>();
  for (const { status } of findings) counts.set(status, (counts.get(status) ?? 0) + 1);
  const visibleStatuses = findingStatusOrder.filter(status => counts.has(status));
  const verification = report?.status === "verified" && report.evidence.verification?.valid
    ? report.evidence.verification : undefined;
  const baseVerification = verification?.network === "eip155:8453" ? verification : undefined;
  const stopped = job.stage === "failed" || job.stage === "cancelled";
  const website = job.reportType === "website";
  const isDomainReport = job.reportType === "domain";
  const steps = isDomainReport ? ["Authorize payment", "Generate Primus proofs", "Check Base verifier", "Confirm payment", "Save report"]
    : website ? ["Confirm payment", "Check connection", "Save report"] : ["Confirm payment", "Generate Primus proof", "Check Base verifier", "Save report"];
  const current = job.stage === "completed" ? steps.length - 1 : isDomainReport && ["settling", "reconciling"].includes(job.stage) ? 3 : job.stage === "verifying" ? 2
    : job.paymentState === "settled" || job.stage === "proving" ? 1 : 0;
  const progress = job.stage === "completed" ? "Opening your saved report…" : "AttestDNS saves the outcome in this wallet’s history.";
  return <section ref={m.resultRef} tabIndex={-1} className="attest-card attest-result" aria-labelledby="progress-title">
    <div className="attest-section-head">
      <h2 id="progress-title">{report?.title ?? statusLabel(job)}</h2>
      {report ? <span className="attest-result-tag">{verification ? "Primus proof verified" : report.status === "observed" ? "Connection observed" : "Check unavailable"}</span>
        : !terminal.includes(job.stage) && <output aria-label="Elapsed time">{Math.max(0, Math.floor((m.clock - Date.parse(job.createdAt)) / 1000))}s</output>}
    </div>
    {report ? <>
      <article className="attest-report" aria-label="Verification report">
        {report.kind !== "domain" && <p className="attest-report-summary">{report.summary}</p>}
        {visibleStatuses.length > 0 && <ul className="attest-finding-overview" role="list" aria-label="Finding status summary">
          {visibleStatuses.map(status => <li key={status} className="attest-finding-status" data-status={status}>
            <strong>{counts.get(status)}</strong> {findingStatusLabels[status]}
          </li>)}
        </ul>}
        <dl className="attest-details attest-report-facts">
          <dt>Source</dt><dd>{report.sourceUrl.startsWith("https://")
            ? <a href={report.sourceUrl} target="_blank" rel="noreferrer">{report.sourceUrl} ↗</a> : report.sourceUrl}</dd>
          <dt>Checked</dt><dd><time dateTime={report.observedAt}>{new Date(report.observedAt).toLocaleString()}</time></dd>
          <dt>Payment</dt><dd>{usdc(report.evidence.payment.amount)} USDC · <a href={"https://basescan.org/tx/" + report.evidence.payment.transaction} target="_blank" rel="noreferrer">View payment on BaseScan ↗</a></dd>
        </dl>
        <section className="attest-proof-status" data-verified={Boolean(verification)} aria-label="Primus attestation status">
          <h3>{baseVerification ? (isDomainReport ? "Primus proofs passed the Base verifier" : "Primus proof passed the Base verifier") : verification ? "Primus proof verified" : report.kind === "website" ? "No Primus attestation requested" : "Primus proof unavailable"}</h3>
          {baseVerification ? <>
            <p>{isDomainReport ? "The signed DNS replies passed read-only verification on Base. Download the proofs to see the exact replies and verification blocks."
              : "The verifier checked the signed proof using the state at Base block " + baseVerification.blockNumber + ". This read-only check creates no proof transaction."}</p>
            {receipt?.domain && <p>IPv4 proof block {receipt.domain.dnsProofs[0]?.verification.blockNumber} · IPv6 proof block {receipt.domain.dnsProofs[1]?.verification.blockNumber}</p>}
            <a href={"https://basescan.org/address/" + baseVerification.verifier} target="_blank" rel="noreferrer">View Primus verifier contract ↗</a>
          </> : report.kind === "website" ? <p>This earlier report used direct HTTPS and DNS observations.</p>
            : <p>{verification ? "The verifier accepted the original signed proof on " + verification.network + "." : "See the findings for the reason this check could not produce a verified proof."}</p>}
        </section>
        <section aria-labelledby="finding-title">
          <h3 id="finding-title">Findings</h3>
          <details className="attest-finding-guide">
            <summary>How to read these statuses</summary>
            <p>Each status describes one check. Primus verification confirms the signed evidence.</p>
            <dl>
              {visibleStatuses.map(status => <React.Fragment key={status}>
                <dt>{findingStatusLabels[status]}</dt><dd>{findingStatusHelp[status]}</dd>
              </React.Fragment>)}
            </dl>
          </details>
          <ul className="attest-findings" role="list">
            {findings.map(({ finding, status }) => <li className="attest-finding" data-status={status} key={finding.key}>
              <div className="attest-finding-head">
                <strong>{finding.label}</strong>
                <span className="attest-finding-status" data-status={status}>{findingStatusLabels[status]}</span>
              </div>
              <p className="attest-finding-value">{finding.value === "" ? "(empty string)" : finding.value ?? finding.result}</p>
            </li>)}
          </ul>
        </section>
        <p className="attest-help">{report.scope}</p>
      </article>
      <div className="attest-buttons">
        <button type="button" className="attest-primary" onClick={() => m.downloadReport()}>Download report</button>
        <button type="button" className="attest-secondary" onClick={() => m.downloadReport("json")}>Download evidence JSON</button>
        {receipt && <button type="button" className="attest-secondary" onClick={m.download}>{isDomainReport ? "Download Primus proofs" : "Download Primus proof"}</button>}
        <button type="button" className="attest-secondary" onClick={m.newReport}>New report</button>
      </div>
      <details className="attest-proof">
        <summary>{receipt ? "Evidence and original Primus proof" : "Evidence details"}</summary>
        <p>Report ID <code>{report.id}</code></p>
        {report.evidence.website?.certificateFingerprint && <p>Certificate SHA-256 <code>{report.evidence.website.certificateFingerprint}</code></p>}
        {report.evidence.errorCode && <p>Check outcome <code>{report.evidence.errorCode}</code></p>}
        {receipt && <>
          <pre tabIndex={0} aria-label="Original Primus attestation JSON">{JSON.stringify(receipt.domain?.dnsProofs ?? receipt.proof, null, 2)}</pre>
        </>}
      </details>
    </> : stopped ? <>
      <p role="status">{job.error?.message ?? "The job stopped before payment confirmed."}</p>
      <button type="button" className="attest-secondary" onClick={m.newReport}>Edit report request</button>
    </> : <>
      <p role="status" aria-live="polite">{job.error?.message ?? progress}</p>
      <ol className="attest-steps">{steps.map((step, index) =>
        <li key={step} data-state={index < current ? "done" : index === current ? "active" : "waiting"}
          aria-current={index === current ? "step" : undefined}><span aria-hidden="true">{index < current ? "✓" : index + 1}</span>{step}</li>)}</ol>
      <div className="attest-buttons">
        <button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.resume()}>Resume / refresh</button>
        {(job.stage === "payment_authorized" || (isDomainReport && ["proving", "verifying"].includes(job.stage))) && job.paymentState === "authorized" &&
          <button type="button" className="attest-link" disabled={Boolean(m.busy)} onClick={() => void m.cancel()}>Cancel before payment</button>}
      </div>
    </>}
  </section>;
}

function History({ m }: { m: Model }) {
  const [filter, setFilter] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const items = m.history.filter(item => (item.sourceHost + " " + statusLabel(item)).toLowerCase().includes(filter.trim().toLowerCase()));
  return <section className="attest-card attest-history" aria-labelledby="history-title">
    <div className="attest-section-head">
      <h2 id="history-title" ref={heading} tabIndex={-1}>Report history</h2>
      <button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.openHistory()}>Refresh</button>
    </div>
    <p className="attest-help">Saved reports and attempts for {m.address ? shortAddr(m.address) : "your connected wallet"}.</p>
    <label>Search by source or status<input value={filter} onChange={event => setFilter(event.target.value)} placeholder="For example, bybit.com"/></label>
    {!items.length && <p role="status">{m.busy || (filter ? "No matching reports on this page." : "No reports in this wallet’s history yet.")}</p>}
    <ul>{items.map(item => <li key={item.id}>
      <div><strong>{item.sourceHost}</strong><small>{item.reportType === "domain" ? "Domain security report" : item.reportType === "website" ? "Website" : "Provider data"} · {new Date(item.createdAt).toLocaleString()}</small></div>
      <span>{statusLabel(item)}</span>
      <button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.resume(item)}>
        {item.stage === "completed" ? "Open report" : terminal.includes(item.stage) ? "View attempt" : "Resume"}
      </button>
    </li>)}</ul>
    {m.next && <button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.openHistory(m.next!)}>Load more</button>}
  </section>;
}

function App() {
  const m = useAttestDNS();
  return <div className="attest-app">
    <header className="attest-header">
      <a className="attest-brand" href="/" aria-label="PULSE home">PULSE <span>/</span> <b>AttestDNS</b></a>
      <nav aria-label="AttestDNS navigation">
        <span className="attest-network"><i/> Base · USDC</span>
        <button type="button" onClick={() => void m.openHistory()}>History</button>
        <button type="button" className="attest-wallet" onClick={() => m.setDrawer(true)}>{m.address ? shortAddr(m.address) + " · Wallet & funding" : "Wallet & funding"}</button>
      </nav>
    </header>
    <main className="attest-main">
      <section className="attest-hero">
        <span className="eyebrow">ATTESTDNS BY PULSE x402</span>
        <h1>Check a domain. Get verified evidence.</h1>
        <p>See what a malware and phishing filter reported, whether the DNS replies were authenticated, and how the HTTPS connection responded. Get one report with Primus proofs and Base payment evidence.</p>
      </section>
      {m.wallet && m.chain && Number(m.chain) !== 8453 && <div className="attest-error" role="status">
        <span>Use Base to pay for a report with USDC.</span>
        <button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.switchNetwork()}>Switch to Base</button>
      </div>}
      {m.error && <div className="attest-error" role="alert">{m.error}<button type="button" aria-label="Dismiss error" onClick={() => m.setError("")}>×</button></div>}
      <div className="attest-layout"><SourceForm m={m}/><ReportReview m={m}/></div>
      <ReportPanel m={m}/>
      {m.historyOpen && <History m={m}/>}
      <footer className="attest-footer"><span>Powered by PULSE x402 × Primus</span><a href="https://github.com/mssystem1/attestdns" target="_blank" rel="noreferrer">Source & documentation ↗</a></footer>
    </main>
    <SwapPanel key={(m.address ?? "disconnected") + ":" + m.chain} lang="en" open={m.drawer} address={m.address}
      walletName={m.wallet?.providerName ?? ""} networkKey="base" balances={m.balances} gatewayBalance={null} loadingBal={m.balanceLoading}
      requiredPaymentAmount={m.review ? Number(usdc(m.review.terms.amount)) : undefined} emphasize={Boolean(m.review && !m.enough)}
      onClose={() => m.setDrawer(false)} onDisconnect={() => void m.disconnect()} onRefresh={() => void m.refreshBalances()}
      onOkxConnect={() => void m.connect("okx")} onOtherWalletConnect={() => void m.connect("other")}
      onCircleConnect={async () => { throw new Error("Use a supported Base wallet."); }}/>
  </div>;
}

createRoot(document.getElementById("root")!).render(<App/>);
