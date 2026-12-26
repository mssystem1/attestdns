import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { shortAddr } from "../pulse/wallet";
import { SwapPanel } from "../pulse/SwapPanel";
import { fieldLabel, verificationReport } from "../shared/report";
import { apiBase, usdc, type Claim } from "./api";
import { newClaim, useAttestDNS } from "./useAttestDNS";
import "../pulse/styles.css";
import "./styles.css";

type Model = ReturnType<typeof useAttestDNS>;
const exampleSource = "https://www.ai-pulse.tech/attestdns/example-data.json";
const githubStatus = "https://www.githubstatus.com/api/v2/status.json";
const providerSources: Record<string, { name: string; url: string; docs: string; claim?: Claim }> = {
  "www.okx.com": {
    name: "OKX server time", url: "https://www.okx.com/api/v5/public/time",
    docs: "https://www.okx.com/docs-v5/en/#public-data-rest-api-get-system-time",
    claim: { name: "serverTime", path: "$.data[0].ts", operation: "reveal" },
  },
  "www.bybit.com": {
    name: "Bybit maintenance API", url: "https://api.bybit.com/v5/system/status",
    docs: "https://bybit-exchange.github.io/docs/v5/system-status",
  },
};
const labels: Record<string, string> = {
  payment_authorized: "Payment authorized",
  proving: "Creating your Primus proof",
  verifying: "Verifying the result",
  settling: "Confirming payment",
  reconciling: "Confirming payment on Base",
  completed: "Report ready",
  failed: "Report not created",
  cancelled: "Verification cancelled",
};
const steps = ["Authorization", "Read source with Primus", "Check proof", "Confirm payment", "Report"];
const stepIndex: Record<string, number> = { payment_authorized: 0, proving: 1, verifying: 2, settling: 3, reconciling: 3 };
const terminal = ["completed", "failed", "cancelled"];

function SourceForm({ m }: { m: Model }) {
  const hasFields = m.fields.length > 0;
  const reportFields = useRef<HTMLDivElement>(null);
  function addCheck() {
    const existing = new Set(m.claims.map(item => item.path));
    const field = m.fields.find(item => !existing.has(item.path)) ?? m.fields[0];
    if (!field) return;
    m.setReview(null);
    m.setClaims(items => [...items, newClaim(field, items)]);
    requestAnimationFrame(() => reportFields.current?.querySelectorAll<HTMLSelectElement>("select[data-field]").item(m.claims.length)?.focus());
  }
  return <section className="attest-card" aria-labelledby="source-title">
    <h2 id="source-title">Choose your data</h2>
    <form onSubmit={event => {
      event.preventDefault();
      if (hasFields) void m.reviewClaim();
      else void m.loadSource();
    }}>
      <fieldset disabled={Boolean(m.busy || m.active)}>
        <label htmlFor="source">Website or public API address</label>
        <div className="attest-source-row">
          <input id="source" type="text" inputMode="url" required value={m.url} onChange={event => m.changeSource(event.target.value)}
            placeholder="provider.example or https://provider.example/api/record" autoComplete="off" spellCheck={false}
            aria-describedby={m.sourceError ? "source-help source-error" : "source-help"}
            aria-invalid={m.sourceError ? true : undefined}/>
          <button className="attest-secondary" type={hasFields ? "button" : "submit"} disabled={!m.url.trim()}
            onClick={hasFields ? () => void m.loadSource(m.url, false, m.claims) : undefined}>Check source</button>
        </div>
        <p id="source-help" className="attest-help">Check a website’s HTTPS connection or preview the data you could verify from a public API. Both are free.</p>
        <div className="attest-source-examples">
          <button className="attest-link" type="button" onClick={() => void m.loadSource(exampleSource, true)}>Try the public example</button>
          <button className="attest-link" type="button" onClick={() => void m.loadSource(githubStatus, false,
            [{ name: "serviceStatus", path: "$.status.description", operation: "reveal" }])}>Check GitHub service status</button>
        </div>
        {m.sourceError && <p id="source-error" className="attest-form-error" role="alert">{m.sourceError}</p>}
        {m.busy === "Checking website and data" && <p className="attest-help" role="status">Checking the source…</p>}

        {hasFields && <div className="attest-claim-area">
          <div className="attest-section-head">
            <h3>Choose what to verify</h3>
            <span className="attest-chip" role="status">{m.fields.length} fields found</span>
          </div>
          <p className="attest-help">Add more checks if you need several findings in the same report.</p>
          <div className="attest-claims" ref={reportFields}>{m.claims.map((claim, index) => {
            const field = m.fields.find(item => item.path === claim.path);
            return <div className="attest-claim" key={index}>
              {m.claims.length > 1 && <div className="attest-claim-label">
                <b>Report item {index + 1}</b>
                <button type="button" className="attest-link" aria-label={"Remove report item " + (index + 1)}
                  onClick={() => { m.setClaims(items => items.filter((_, i) => i !== index)); m.setReview(null); }}>Remove</button>
              </div>}
              <div className="attest-two">
                <label>Data field
                  <select data-field value={claim.path} onChange={event => m.edit(index, { path: event.target.value, operation: "reveal", value: undefined, unit: undefined })}>
                    {!field && <option value={claim.path}>{fieldLabel(claim.path)} (custom)</option>}
                    {m.fields.map(item => <option key={item.path} value={item.path}>{item.label} · {item.type}</option>)}
                  </select>
                </label>
                <label>What to report
                  <select value={claim.operation} onChange={event => {
                    const operation = event.target.value as Claim["operation"];
                    m.edit(index, { operation, value: operation === "reveal" ? undefined : "", unit: undefined });
                  }}>
                    <option value="reveal">Show the value</option>
                    {(!field || field.type === "text" || claim.operation === "equals") && <option value="equals">Confirm a text match</option>}
                    {(!field || field.numeric || claim.operation === "gte") && <option value="gte">Confirm a minimum</option>}
                  </select>
                </label>
              </div>
              {claim.operation !== "reveal" && <label>
                {claim.operation === "equals" ? "Expected text" : "Minimum value"}
                <input value={claim.value ?? ""} inputMode={claim.operation === "gte" ? "decimal" : "text"}
                  required onChange={event => m.edit(index, { value: event.target.value })}/>
              </label>}
              <p className="attest-help">
                {claim.operation === "reveal" && "The report will include the value the source returned."}
                {claim.operation === "equals" && "The report will name the expected text and confirm the match."}
                {claim.operation === "gte" && "The report shows whether the minimum was met. The exact source value stays private."}
              </p>
              <details className="attest-advanced">
                <summary>Advanced field settings</summary>
                <div className="attest-two">
                  <label>JSON field path
                    <input value={claim.path} required maxLength={512} onChange={event => m.edit(index, { path: event.target.value })} spellCheck={false}/>
                  </label>
                  <label>Report key
                    <input value={claim.name} required maxLength={64} onChange={event => m.edit(index, { name: event.target.value })}/>
                  </label>
                </div>
              </details>
            </div>;
          })}</div>
          <div className="attest-buttons attest-form-actions">
            <button type="button" className="attest-secondary" disabled={m.claims.length >= 16} onClick={addCheck}>+ Add another check</button>
            <button className="attest-primary" type="submit" disabled={!m.available || !m.claims.length}>
              {m.busy || (m.address ? "Review source & fee →" : "Connect wallet to review →")}
            </button>
          </div>
          {!m.available && <p className="attest-help" role="status">{m.catalog ? "Purchases are temporarily unavailable." : "Connecting to AttestDNS…"}</p>}
        </div>}
      </fieldset>
    </form>
  </section>;
}

function findingPlan(claim: Claim) {
  const label = fieldLabel(claim.path);
  if (claim.operation === "reveal") return "Show " + label.toLowerCase();
  if (claim.operation === "equals") return label + " matches " + JSON.stringify(claim.value || "…");
  return label + " meets minimum " + (claim.value || "…");
}

function WebsiteResult({ m }: { m: Model }) {
  const check = m.sourceCheck!;
  const site = check.website;
  const suggested = providerSources[site.hostname] ?? providerSources["www." + site.hostname];
  const result = site.responseType === "redirect" ? "Redirect returned" : site.status >= 400 ? "Request declined by the source" :
    site.responseType === "webpage" ? "Website page returned" : "Source responded";
  return <aside className="attest-card attest-review-card" aria-labelledby="website-title">
    <div className="attest-section-head"><h2 id="website-title">Website check</h2><span className="attest-result-tag">Free</span></div>
    <div className="attest-preview-sheet">
      <span className="attest-preview-title">Valid HTTPS connection</span>
      <p>AttestDNS connected to <strong>{site.hostname}</strong> using a valid certificate for that host.</p>
    </div>
    <dl className="attest-details">
      <dt>Host</dt><dd>{site.hostname}</dd>
      <dt>Response</dt><dd>{result} · HTTP {site.status}</dd>
      {site.redirectHost && <><dt>Redirect host</dt><dd>{site.redirectHost}</dd></>}
      <dt>DNSSEC</dt><dd>{site.dnssec === "secure" ? "Verified by the resolver" : site.dnssec === "insecure" ? "Unsigned DNS response" : "Unavailable"}</dd>
      {site.certificateExpiresAt && <><dt>Certificate expires</dt><dd>{new Date(site.certificateExpiresAt).toLocaleDateString()}</dd></>}
    </dl>
    <p className="attest-help">These observations describe the connection. To get a report backed by Primus, choose data from a public JSON API.</p>
    {suggested && suggested.url !== site.url && <div className="attest-buttons">
      <button className="attest-primary" type="button" disabled={Boolean(m.busy)}
        onClick={() => void m.loadSource(suggested.url, false, suggested.claim ? [suggested.claim] : undefined)}>Check {suggested.name}</button>
      <a href={suggested.docs} target="_blank" rel="noreferrer">Official API docs ↗</a>
    </div>}
    {site.status >= 400 && check.reason && <p className="attest-help">{check.reason}</p>}
    <button type="button" className="attest-secondary attest-check-download" onClick={m.downloadWebsiteCheck}>Download website check</button>
  </aside>;
}

function ReportReview({ m }: { m: Model }) {
  if (m.sourceCheck && !m.sourceCheck.preview) return <WebsiteResult m={m}/>;
  const preview = m.review;
  const expired = preview && preview.expiresAt <= m.clock;
  const items = preview?.request.claims ?? (m.fields.length ? m.claims : []);
  return <aside className="attest-card attest-review-card" aria-labelledby="review-title">
    <h2 id="review-title">Report preview</h2>
    <div className="attest-preview-sheet">
      <span className="attest-preview-title">Verified data report</span>
      {items.length ? <ul>{items.map((item, index) => <li key={index}>{findingPlan(item)}</li>)}</ul>
        : <p>Select a field to see what your report will cover.</p>}
      <div className="attest-preview-evidence">Source link · Observation time · Primus proof</div>
    </div>
    {preview ? <>
      <dl className="attest-details">
        <dt>Source</dt><dd>{preview.request.targetUrl}</dd>
        <dt>Receives report</dt><dd title={preview.request.recipient}>{shortAddr(preview.request.recipient)}</dd>
        <dt>Payment network</dt><dd>Base</dd>
      </dl>
      <div className="attest-price"><span>Report and proof</span><strong>{usdc(preview.terms.amount)} <small>USDC</small></strong></div>
      <p className="attest-help">You sign a USDC authorization. The service charges you once it has saved the verified result.</p>
      {expired ? <button type="button" className="attest-primary" onClick={() => void m.reviewClaim()} disabled={Boolean(m.busy)}>Refresh price</button>
        : <button type="button" className="attest-primary" disabled={Boolean(m.busy || m.balanceLoading)} onClick={() => void m.pay()}>
          {m.busy || (m.balanceLoading ? "Checking Base balance…" : m.enough ? "Pay & verify →" : "Fund USDC to continue →")}
        </button>}
      <p className="attest-quote-time">{expired ? "This price expired." : "Price valid for " + Math.max(0, Math.ceil((preview.expiresAt - m.clock) / 1000)) + "s"}</p>
      <details className="attest-advanced">
        <summary>Payment details</summary>
        <p>Native USDC on Base. Payee <code>{preview.terms.payTo}</code>.</p>
      </details>
    </> : <p className="attest-help attest-review-note">Review the price after choosing the report contents.</p>}
    <a className="attest-api-link" href={apiBase + "/openapi.json"} target="_blank" rel="noreferrer">Agent API ↗</a>
  </aside>;
}

function ReportPanel({ m }: { m: Model }) {
  const job = m.job;
  const receipt = m.receipt?.id === job?.id ? m.receipt : null;
  if (!job) return null;
  const stopped = job.stage === "failed" || job.stage === "cancelled";
  const done = job.stage === "completed";
  const report = receipt ? verificationReport(receipt) : null;
  return <section ref={m.resultRef} tabIndex={-1} className="attest-card attest-result" aria-labelledby="progress-title">
    <div className="attest-section-head">
      <h2 id="progress-title">{labels[job.stage] ?? job.stage}</h2>
      {report ? <span className="attest-result-tag">Verified on Base</span> : !terminal.includes(job.stage) &&
        <output aria-label="Elapsed time">{Math.max(0, Math.floor((m.clock - Date.parse(job.createdAt)) / 1000))}s</output>}
    </div>
    {report && receipt ? <>
      <article className="attest-report" aria-label="Verification report">
        <p className="attest-report-summary">{report.summary}</p>
        <dl className="attest-details attest-report-facts">
          <dt>Source</dt><dd>{report.sourceUrl.startsWith("https://")
            ? <a href={report.sourceUrl} target="_blank" rel="noreferrer">{report.sourceUrl} ↗</a>
            : report.sourceUrl}</dd>
          <dt>Observed</dt><dd><time dateTime={report.observedAt}>{new Date(report.observedAt).toLocaleString()}</time></dd>
          <dt>Report ID</dt><dd><code>{report.id}</code></dd>
        </dl>
        <h3>Findings</h3>
        <div className="attest-findings">{report.findings.map(finding => <div className="attest-finding" key={finding.key}>
          <div className="attest-section-head">
            <strong>{finding.label}</strong>
            <span className="attest-result-tag">{finding.outcome === "observed" ? "Observed" : finding.outcome === "matched" ? "Matched" : "Minimum met"}</span>
          </div>
          {finding.outcome === "observed"
            ? <p className="attest-finding-value">{finding.value === "" ? "(empty string)" : finding.value}</p>
            : <p>{finding.result}</p>}
          {finding.exactValueHidden && <p className="attest-help">The exact source value stays private.</p>}
        </div>)}</div>
        <p className="attest-help">{report.scope}</p>
      </article>
      <div className="attest-buttons">
        <button type="button" className="attest-primary" onClick={m.downloadReport}>Download report</button>
        <button type="button" className="attest-secondary" onClick={m.download}>Download original proof JSON ↓</button>
        <button type="button" className="attest-secondary" onClick={m.verifyAgain}>Verify again</button>
      </div>
      <details className="attest-proof">
        <summary>Verification evidence and original proof</summary>
        <p>Primus verifier <code>{receipt.verification.verifier}</code> confirmed the proof at Base block {receipt.verification.blockNumber}.</p>
        <p>Paid {usdc(receipt.payment.amount)} USDC · <a href={"https://basescan.org/tx/" + receipt.payment.transaction} target="_blank" rel="noreferrer">Payment on Base ↗</a></p>
        <pre tabIndex={0} aria-label="Original Primus attestation JSON">{JSON.stringify(receipt.proof, null, 2)}</pre>
      </details>
    </> : stopped ? <>
      <p role="status">{job.error?.message ?? "Verification was cancelled before payment settlement."}</p>
      <p className="attest-help">No payment was settled. Review the source or choose different data before starting again.</p>
      <button type="button" className="attest-secondary" onClick={m.editRequest}>Edit source and checks</button>
    </> : <>
      <p role="status" aria-live="polite">{job.error?.message ?? (done ? "Opening your saved report…" : "You can reopen this verification from wallet history.")}</p>
      <ol className="attest-steps">
        {steps.map((step, index) => {
          const current = stepIndex[job.stage] ?? -1;
          return <li key={step} data-state={index < current ? "done" : index === current ? "active" : "waiting"}
            aria-current={index === current ? "step" : undefined}><span aria-hidden="true">{index < current ? "✓" : index + 1}</span>{step}</li>;
        })}
      </ol>
      <div className="attest-buttons">
        <button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.resume()}>Resume / refresh</button>
        {!["settling", "reconciling", "completed"].includes(job.stage) &&
          <button type="button" className="attest-link" disabled={Boolean(m.busy)} onClick={() => void m.cancel()}>Cancel before settlement</button>}
      </div>
    </>}
  </section>;
}

function History({ m }: { m: Model }) {
  const [filter, setFilter] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const items = m.history.filter(item => (item.sourceHost + " " + item.stage + " " + (labels[item.stage] ?? "")).toLowerCase().includes(filter.trim().toLowerCase()));
  return <section className="attest-card attest-history" aria-labelledby="history-title">
    <div className="attest-section-head">
      <h2 id="history-title" ref={heading} tabIndex={-1}>Report history</h2>
      <button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.openHistory()}>Refresh</button>
    </div>
    <p className="attest-help">Reports and verification attempts {m.address ? "for " + shortAddr(m.address) : "from your connected wallet"}.</p>
    <label>Search by source or status<input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Example: Report ready"/></label>
    {!items.length && <p role="status">{m.busy || (filter ? "No matching reports on this page." : "No reports in this wallet's history yet.")}</p>}
    <ul>{items.map(item => <li key={item.id}>
      <div><strong>{item.sourceHost}</strong><small>{new Date(item.createdAt).toLocaleString()}</small></div>
      <span>{labels[item.stage] ?? item.stage}</span>
      <button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.resume(item)}>
        {item.stage === "completed" ? "Open report" : terminal.includes(item.stage) ? "View details" : "Resume"}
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
        <h1>Verify what a source said.</h1>
        <p>Check a website’s HTTPS connection, or turn a public API response into a readable report. Paid reports include the selected findings, observation time, and original Primus proof.</p>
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
