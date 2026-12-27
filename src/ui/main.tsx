import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { shortAddr } from "../pulse/wallet";
import { SwapPanel } from "../pulse/SwapPanel";
import { apiBase, usdc, type UiJob } from "./api";
import { useAttestDNS } from "./useAttestDNS";
import "../pulse/styles.css";
import "./styles.css";

type Model = ReturnType<typeof useAttestDNS>;
const connectionChoice = { id: "website", title: "Connection report", detail: "Check HTTPS, DNS and the response from this address." } as const;
const labels: Record<string, string> = {
  payment_authorized: "Confirming payment on Base",
  settling: "Confirming payment on Base",
  reconciling: "Checking payment confirmation",
  checking: "Checking the website",
  proving: "Reading the provider with Primus",
  verifying: "Checking the Primus proof with the Base verifier",
  completed: "Report ready",
  failed: "Stopped before payment",
  cancelled: "Cancelled before payment",
};
const terminal = ["completed", "failed", "cancelled"];
function statusLabel(job: UiJob) {
  if (job.reportStatus === "verified") return "Primus proof verified";
  if (job.reportStatus === "observed") return "Connection observed";
  if (job.reportStatus === "unavailable") return "Report ready · Check unavailable";
  return labels[job.stage] ?? job.stage;
}

function SourceForm({ m }: { m: Model }) {
  const choices = m.sourcePreset ? [connectionChoice, m.sourcePreset] : [];
  const recovery = m.sourceError?.recovery;
  return <form className="attest-card attest-form" onSubmit={event => { event.preventDefault(); void m.reviewReport(); }}>
    <h2 id="report-form-title" tabIndex={-1}>Enter your source</h2>
    <fieldset disabled={Boolean(m.busy || m.active)}>
      <label htmlFor="source">Website or API address</label>
      <input id="source" type="text" inputMode="url" required value={m.url} onChange={event => m.changeSource(event.target.value)}
        placeholder="https://example.com" autoComplete="off" spellCheck={false}
        aria-describedby={m.sourceError ? "source-help source-error" : "source-help"}
        aria-invalid={m.sourceError ? true : undefined}/>
      <p id="source-help" className="attest-help">Use the full address to check a specific page or API endpoint.</p>
      {choices.length > 0 && <fieldset className="attest-source-reports">
        <legend>Reports for {m.sourceHost}</legend>
        <div className="attest-report-choices">
          {choices.map(item => <label className="attest-report-choice" key={item.id}>
            <input type="radio" name="report-kind" value={item.id} checked={m.choice === item.id}
              onChange={() => m.chooseReport(item.id)}/>
            <span><strong>{item.title}</strong><small>{item.detail}</small></span>
          </label>)}
        </div>
      </fieldset>}
      {m.sourceError && <div className="attest-form-error">
        <p id="source-error" role="alert">{m.sourceError.message}</p>
        {recovery?.action === "review_website_report" && m.preset && <>
          <p>A connection report records how this address responds and includes the available HTTPS and DNS evidence.</p>
          <button className="attest-secondary" type="button" onClick={() => m.chooseReport("website")}>Choose connection report</button>
        </>}
        {recovery?.action === "review_redirect" && <>
          <p>Redirect destination <code>{recovery.targetUrl}</code></p>
          <button className="attest-secondary" type="button" onClick={() => m.useRedirectAddress(recovery.targetUrl)}>Use redirect address</button>
        </>}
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
      <span className="attest-preview-title">{m.preset?.title ?? "Website connection report"}</span>
      {m.preset ? <ul>
        <li>{m.preset.detail}</li><li>A signed Primus proof when it passes the Base verifier.</li>
      </ul> : <ul>
        <li>Whether the HTTPS certificate is valid for {m.sourceHost ? <strong>{m.sourceHost}</strong> : "the host"} and when it expires.</li>
        <li>Whether DNSSEC authenticated the reply and whether the DNS malware filter flagged the hostname.</li>
        <li>How this exact address responded, including redirects and denied access.</li>
      </ul>}
      <div className="attest-preview-evidence">{m.preset ? "Primus data report" : "Direct website check · No Primus attestation"}</div>
    </div>
    {review ? <>
      <dl className="attest-details">
        <dt>Source</dt><dd>{review.request.targetUrl}</dd>
        <dt>Wallet</dt><dd title={review.request.recipient}>{shortAddr(review.request.recipient)}</dd>
      </dl>
      <div className="attest-price"><span>One report on Base</span><strong>{usdc(review.terms.amount)} <small>USDC</small></strong></div>
      <p className="attest-help">{m.preset
        ? "Payment confirms first. AttestDNS then records the data check’s outcome and includes a Primus proof when available."
        : "Payment confirms first. AttestDNS then checks this address and saves the outcome, including a redirect or refusal."}</p>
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
  const verification = report?.kind === "data" && report.status === "verified" && report.evidence.verification?.valid
    ? report.evidence.verification : undefined;
  const baseVerification = verification?.network === "eip155:8453" ? verification : undefined;
  const stopped = job.stage === "failed" || job.stage === "cancelled";
  const website = job.reportType === "website";
  const steps = website ? ["Confirm payment", "Check connection", "Save report"] : ["Confirm payment", "Generate Primus proof", "Check Base verifier", "Save report"];
  const current = job.stage === "completed" ? steps.length - 1 : job.stage === "verifying" ? 2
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
        <p className="attest-report-summary">{report.summary}</p>
        <dl className="attest-details attest-report-facts">
          <dt>Source</dt><dd>{report.sourceUrl.startsWith("https://")
            ? <a href={report.sourceUrl} target="_blank" rel="noreferrer">{report.sourceUrl} ↗</a> : report.sourceUrl}</dd>
          <dt>Checked</dt><dd><time dateTime={report.observedAt}>{new Date(report.observedAt).toLocaleString()}</time></dd>
          <dt>Payment</dt><dd>{usdc(report.evidence.payment.amount)} USDC · <a href={"https://basescan.org/tx/" + report.evidence.payment.transaction} target="_blank" rel="noreferrer">View payment on BaseScan ↗</a></dd>
        </dl>
        <section className="attest-proof-status" data-verified={Boolean(verification)} aria-label="Primus attestation status">
          <h3>{baseVerification ? "Primus proof passed the Base verifier" : verification ? "Primus proof verified" : report.kind === "website" ? "No Primus attestation requested" : "Primus proof unavailable"}</h3>
          {baseVerification ? <>
            <p>The verifier checked the signed proof using the state at Base block {baseVerification.blockNumber}. This read-only check creates no proof transaction.</p>
            <a href={"https://basescan.org/address/" + baseVerification.verifier} target="_blank" rel="noreferrer">View Primus verifier contract ↗</a>
          </> : report.kind === "website" ? <p>This report uses direct HTTPS and DNS observations. Choose a supported API data report to request a signed Primus proof.</p>
            : <p>{verification ? "The verifier accepted the original signed proof on " + verification.network + "." : "See the findings for the reason this check could not produce a verified proof."}</p>}
        </section>
        <h3>Findings</h3>
        <div className="attest-findings">{report.findings.map(finding => <div className="attest-finding" key={finding.key}>
          <strong>{finding.label}</strong>
          <p className="attest-finding-value">{finding.value === "" ? "(empty string)" : finding.value ?? finding.result}</p>
        </div>)}</div>
        <p className="attest-help">{report.scope}</p>
      </article>
      <div className="attest-buttons">
        <button type="button" className="attest-primary" onClick={() => m.downloadReport()}>Download report</button>
        <button type="button" className="attest-secondary" onClick={() => m.downloadReport("json")}>Download evidence JSON</button>
        {receipt && <button type="button" className="attest-secondary" onClick={m.download}>Download Primus proof</button>}
        <button type="button" className="attest-secondary" onClick={m.newReport}>New report</button>
      </div>
      <details className="attest-proof">
        <summary>{receipt ? "Evidence and original Primus proof" : "Evidence details"}</summary>
        <p>Report ID <code>{report.id}</code></p>
        {report.evidence.website?.certificateFingerprint && <p>Certificate SHA-256 <code>{report.evidence.website.certificateFingerprint}</code></p>}
        {report.evidence.errorCode && <p>Check outcome <code>{report.evidence.errorCode}</code></p>}
        {receipt && <>
          <pre tabIndex={0} aria-label="Original Primus attestation JSON">{JSON.stringify(receipt.proof, null, 2)}</pre>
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
        {job.stage === "payment_authorized" && job.paymentState !== "settled" &&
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
      <div><strong>{item.sourceHost}</strong><small>{item.reportType === "website" ? "Website" : "Provider data"} · {new Date(item.createdAt).toLocaleString()}</small></div>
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
        <h1>Get evidence from a website or API.</h1>
        <p>Choose what to verify and pay once in Base USDC. Get a readable report with findings, proof of payment, and verifiable source evidence when available.</p>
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
