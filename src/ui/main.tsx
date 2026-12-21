import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { shortAddr } from "../pulse/wallet";
import { SwapPanel } from "../pulse/SwapPanel";
import { apiBase, usdc, type Claim } from "./api";
import { newClaim, useAttestDNS } from "./useAttestDNS";
import "../pulse/styles.css";
import "./styles.css";

type Model = ReturnType<typeof useAttestDNS>;
const labels: Record<string, string> = { payment_authorized: "Payment authorized", proving: "Creating your Primus proof", verifying: "Checking the original proof", settling: "Settling your USDC payment", reconciling: "Confirming payment on Base", completed: "Attestation ready", failed: "Attestation stopped", cancelled: "Attestation cancelled" };
const steps = ["Payment authorization", "Primus attestation", "Independent proof check", "USDC settlement", "Your receipt"];
const stepIndex: Record<string, number> = { payment_authorized: 0, proving: 1, verifying: 2, settling: 3, reconciling: 3, completed: 5 };

function ClaimBuilder({ m }: { m: Model }) {
  return <section className="attest-card" aria-labelledby="claim-title">
    <div className="attest-section-head"><div><span className="eyebrow">01 / SOURCE & CLAIM</span><h2 id="claim-title">What do you want to prove?</h2></div><span className="attest-chip">HTTPS</span></div>
    <form onSubmit={event => { event.preventDefault(); void m.reviewClaim(); }}><fieldset disabled={Boolean(m.busy || m.active)}>
      <label htmlFor="source">HTTPS source URL</label><input id="source" type="url" required value={m.url} onChange={event => { m.setUrl(event.target.value); m.setReview(null); }} placeholder="https://provider.example/api/record" autoComplete="off" spellCheck={false}/>
      <p className="attest-help">Use a public JSON endpoint. The exact source URL and selected claims are included in the signed receipt.</p>
      <button className="attest-link" type="button" onClick={() => { m.setUrl("https://raw.githack.com/mssystem1/attestdns/main/fixtures/public-source.json"); m.setClaims([{ name: "status", path: "$.status", operation: "equals", value: "READY" }]); m.setReview(null); }}>Try the public example</button>
      <div className="attest-claims">{m.claims.map((claim, index) => <div className="attest-claim" key={index}>
        <div className="attest-claim-label"><b>Claim {index + 1}</b>{m.claims.length > 1 && <button type="button" className="attest-link" onClick={() => { m.setClaims(list => list.filter((_, i) => i !== index)); m.setReview(null); }} aria-label={"Remove claim " + (index + 1)}>Remove</button>}</div>
        <div className="attest-two"><label>Receipt field name<input value={claim.name} required maxLength={64} onChange={event => m.edit(index, { name: event.target.value })}/></label><label>JSON field path<input value={claim.path} required placeholder="$.status" onChange={event => m.edit(index, { path: event.target.value })} spellCheck={false}/></label></div>
        <div className="attest-two"><label>Prove<select value={claim.operation} onChange={event => m.edit(index, { operation: event.target.value as Claim["operation"], value: event.target.value === "reveal" ? undefined : "" })}><option value="reveal">Reveal this field</option><option value="equals">Equals a value</option><option value="gte">At least a number</option></select></label>{claim.operation !== "reveal" && <label>{claim.operation === "gte" ? "Minimum value" : "Expected text"}<input value={claim.value ?? ""} required onChange={event => m.edit(index, { value: event.target.value })}/></label>}</div>
        <p className="attest-help">{claim.operation === "reveal" ? "This field's value will appear in the signed receipt." : "The signed proof asserts this condition; the source value stays undisclosed."}</p>
        {claim.operation === "gte" && <label>Unit (optional reference)<input value={claim.unit ?? ""} maxLength={32} placeholder="Use the provider's units" onChange={event => m.edit(index, { unit: event.target.value || undefined })}/><small className="attest-help">Attest the provider's currency or unit field separately when it matters.</small></label>}
      </div>)}</div>
      <button type="button" className="attest-secondary" disabled={m.claims.length >= 16} onClick={() => { m.setClaims(list => [...list, newClaim(list.length + 1)]); m.setReview(null); }}>+ Add claim</button>
      <button className="attest-primary attest-review" type="submit" disabled={!m.available}>{m.busy || (m.address ? "Review source & fee →" : "Connect wallet to review →")}</button>
    </fieldset></form>
    {!m.available && <p className="attest-help" role="status">{m.catalog ? "Purchases are unavailable while the service checks its configuration." : "Connecting to AttestDNS…"}</p>}
  </section>;
}

function ReviewPanel({ m }: { m: Model }) {
  const review = m.review; const expired = review && review.expiresAt <= m.clock;
  return <aside className="attest-card attest-review-card" aria-labelledby="review-title"><span className="eyebrow">02 / REVIEW & VERIFY</span><h2 id="review-title">Your attestation</h2>
    {review ? <>
      <dl className="attest-details"><dt>Source</dt><dd>{review.request.targetUrl}</dd><dt>Disclosure</dt><dd>{review.request.claims?.map(claim => <p key={claim.name}><code>{claim.path}</code> {claim.operation === "reveal" ? "→ " + claim.name : (claim.operation === "equals" ? "equals " : "≥ ") + claim.value}</p>)}</dd><dt>Recipient</dt><dd>{shortAddr(review.request.recipient)}</dd><dt>Payment</dt><dd>Base · native USDC</dd><dt>Payee</dt><dd><code>{shortAddr(review.terms.payTo)}</code></dd></dl>
      <div className="attest-price"><span>One attestation</span><strong>{usdc(review.terms.amount)} <small>USDC</small></strong></div>
      <p className="attest-help">Your wallet signs a payment authorization. The facilitator pays settlement gas. The service settles after saving a verified proof.</p>
      <button type="button" className="attest-primary" disabled={Boolean(m.busy || expired)} onClick={() => void m.pay()}>{m.busy || (expired ? "Quote expired — review again" : m.enough ? "Pay & verify →" : "Fund USDC to continue →")}</button>
      <p className="attest-quote-time">{expired ? "Review the source again for current terms." : "Quote expires in " + Math.max(0, Math.ceil((review.expiresAt - m.clock) / 1000)) + " seconds"}</p>
    </> : <div className="attest-review-empty"><div className="attest-orbit" aria-hidden="true">✓</div><h3>A proof of exactly what matters.</h3><p>Review your source, selected fields and USDC fee here before any payment signature.</p><ul><li>Signed source and claims</li><li>Independent Base verifier check</li><li>Private wallet-owned history</li></ul></div>}
    <a className="attest-api-link" href={apiBase + "/openapi.json"} target="_blank" rel="noreferrer">Building an AI agent? View the API ↗</a>
  </aside>;
}

function ReceiptPanel({ m }: { m: Model }) {
  const job = m.job; if (!job) return null; const receipt = m.receipt;
  return <section ref={m.resultRef} tabIndex={-1} className="attest-card attest-result" aria-labelledby="progress-title">
    <div className="attest-section-head"><div><span className="eyebrow">{job.id}</span><h2 id="progress-title">{labels[job.stage] ?? job.stage}</h2></div><output aria-label="Elapsed time">{Math.max(0, Math.floor(((receipt || ["failed", "cancelled"].includes(job.stage) ? Date.parse(job.updatedAt) : m.clock) - Date.parse(job.createdAt)) / 1000))}s</output></div>
    <p role="status" aria-live="polite">{job.error?.message ?? (job.stage === "completed" ? "Your original Primus proof and confirmed payment are ready." : "You can leave and recover this job from wallet history.")}</p>
    <ol className="attest-steps">{steps.map((step, index) => <li key={step} data-state={index < (stepIndex[job.stage] ?? -1) ? "done" : index === stepIndex[job.stage] ? "active" : "waiting"}><span>{index < (stepIndex[job.stage] ?? -1) ? "✓" : index + 1}</span>{step}</li>)}</ol>
    {receipt ? <>
      <dl className="attest-receipt-claims">{receipt.claims.map(claim => <React.Fragment key={claim.name}><dt>{claim.name}</dt><dd>{claim.operation === "reveal" ? claim.value : "Condition satisfied"}</dd></React.Fragment>)}</dl>
      <div className="attest-buttons"><button type="button" className="attest-primary" onClick={m.download}>Download receipt JSON ↓</button><a href={"https://basescan.org/tx/" + receipt.payment.transaction} target="_blank" rel="noreferrer">Payment on Base ↗</a><button type="button" className="attest-secondary" onClick={m.verifyAgain}>Verify again</button></div>
      <details className="attest-proof"><summary>Inspect original signed proof</summary><p>Checked by Primus verifier <code>{receipt.verification.verifier}</code> at Base block {receipt.verification.blockNumber}.</p><pre tabIndex={0} aria-label="Original Primus attestation JSON">{JSON.stringify(receipt.proof, null, 2)}</pre></details>
    </> : <div className="attest-buttons"><button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.resume()}>Resume / refresh</button>{!["settling", "reconciling", "completed", "failed", "cancelled"].includes(job.stage) && <button type="button" className="attest-link" disabled={Boolean(m.busy)} onClick={() => void m.cancel()}>Cancel before settlement</button>}</div>}
  </section>;
}

function App() {
  const m = useAttestDNS(); const [filter, setFilter] = useState("");
  return <div className="attest-app">
    <header className="attest-header"><a className="attest-brand" href="/" aria-label="PULSE home">PULSE <span>/</span> <b>AttestDNS</b></a><nav aria-label="AttestDNS navigation"><span className="attest-network"><i/> Base · USDC</span><button type="button" onClick={() => void m.openHistory()}>History</button><button type="button" className="attest-wallet" onClick={() => m.setDrawer(true)}>{m.address ? shortAddr(m.address) + " · Wallet & funding" : "Wallet & funding"}</button></nav></header>
    <main className="attest-main">
      <section className="attest-hero"><span className="eyebrow">ATTESTDNS BY PULSE x402</span><h1>Attest the fact.<br/><em>Keep the rest private.</em></h1><p>Turn selected HTTPS fields into a verifiable Primus attestation. Pay in USDC. Keep your receipts with your wallet.</p><div className="attest-tags"><span>Primus zkTLS</span><span>Selective disclosure</span><span>x402 payments</span></div></section>
      {m.wallet && m.chain && Number(m.chain) !== 8453 && <div className="attest-error" role="status"><span>Select Base in your wallet to use native USDC.</span><button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.switchNetwork()}>Switch to Base</button></div>}
      {m.error && <div className="attest-error" role="alert">{m.error}<button type="button" aria-label="Dismiss error" onClick={() => m.setError("")}>×</button></div>}
      <div className="attest-layout"><ClaimBuilder m={m}/><ReviewPanel m={m}/></div><ReceiptPanel m={m}/>
      {m.historyOpen && <section className="attest-card attest-history" aria-labelledby="history-title"><div className="attest-section-head"><div><span className="eyebrow">CONNECTED WALLET</span><h2 id="history-title">Your attestation history</h2></div><button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.openHistory()}>Refresh</button></div>
        <p className="attest-help">Private receipts for {m.address ? shortAddr(m.address) : "your connected wallet"}. Payments require their own authorization.</p>
        <label>Filter by source or status<input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Source hostname or completed"/></label>
        {m.history.length === 0 ? <p>{m.busy || "No attestations in this wallet's history yet."}</p> : <ul>{m.history.filter(item => (item.sourceHost + " " + item.stage).toLowerCase().includes(filter.toLowerCase())).map(item => <li key={item.id}><div><strong>{item.sourceHost}</strong><small>{new Date(item.createdAt).toLocaleString()} · Base</small></div><span>{labels[item.stage] ?? item.stage}</span><button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.resume(item)}>{item.stage === "completed" ? "Open receipt" : "Resume"}</button></li>)}</ul>}
        {m.next && <button type="button" className="attest-secondary" disabled={Boolean(m.busy)} onClick={() => void m.openHistory(m.next!)}>Load more</button>}
      </section>}
      <footer className="attest-footer"><span>Powered by PULSE x402 × Primus</span><a href="https://github.com/mssystem1/attestdns" target="_blank" rel="noreferrer">Source & documentation ↗</a></footer>
    </main>
    <SwapPanel key={(m.address ?? "disconnected") + ":" + m.chain} lang="en" open={m.drawer} address={m.address} walletName={m.wallet?.providerName ?? ""} networkKey="base" balances={m.balances} gatewayBalance={null} loadingBal={m.balanceLoading} requiredPaymentAmount={m.review ? Number(usdc(m.review.terms.amount)) : 0.01} emphasize={Boolean(m.review && !m.enough)} onClose={() => m.setDrawer(false)} onDisconnect={() => void m.disconnect()} onRefresh={() => void m.refreshBalances()} onOkxConnect={() => void m.connect("okx")} onOtherWalletConnect={() => void m.connect("other")} onCircleConnect={async () => { throw new Error("Circle wallet connection is unavailable for this Base release."); }}/>
  </div>;
}
createRoot(document.getElementById("root")!).render(<App/>);
