# AttestDNS by PULSE x402

AttestDNS turns a public domain or HTTPS address into **one domain security report**. It shows Cloudflare’s DNS malware and phishing screening result, DNSSEC authentication, IPv4 and IPv6 records, and the observed HTTPS certificate and HTTP response. Primus zkTLS attests the DNS replies, and AttestDNS checks the original proofs with the Primus verifier on Base. The buyer pays **0.01 native USDC on Base** after the required proofs pass.

[Open AttestDNS](https://ai-pulse.tech/attestdns/) · [TermiX x402 service](https://www.agent.family/base/x402/cmy4jzsxi2phj1j01nka86j2v) · [OpenAPI](https://www.ai-pulse.tech/attestdns/api/openapi.json) · [Public Primus proof samples](docs/evidence/primus-domain-dns.json)

A buyer or agent can share the exact DNS evidence behind a domain check, including a finding that warrants attention. A recipient can verify the original artifacts independently. The report records a specific hostname, lookup and time, so it works as evidence for a review or a later comparison.

## What the report delivers

| Finding | How it is established |
| --- | --- |
| Malware and phishing screening | Cloudflare’s filtering resolver returns the A and AAAA answers. Primus attests those replies and AttestDNS uses them to identify a reported block, an allowed lookup or an inconclusive result. |
| DNSSEC | The proofs carry Cloudflare’s authentication flags. The report shows whether both replies authenticated. |
| IPv4 and IPv6 | Each DNS proof carries the answer for its address family, including an empty reply when that family has no record. |
| HTTPS and HTTP | AttestDNS directly observes the exact requested address using its pinned HTTPS client. Findings include the certificate, its expiry and fingerprint when available, and the response such as HTTP 200, a redirect or denied access. |
| Selected API fields | Agents can include a reveal or condition from a compatible public JSON API in the same purchase. Primus produces an additional proof for the requested data. |
| Delivery | Read the findings in the browser, export Markdown or evidence JSON, download the original Primus proof bundle, and open the confirmed Base USDC payment. |

### Read the findings

A count at the top groups findings by status. Each row explains its result. **How to read these statuses** expands a guide in the report, and the Markdown download uses the same labels.

| Status | Meaning |
| --- | --- |
| **OK** | The individual check passed at the time shown. |
| **Needs attention** | Review a limitation such as unauthenticated DNS, a redirect or HTTP 403. |
| **Issue found** | The check observed a specific problem such as a DNS block, TLS verification failure or HTTP error. |
| **Unknown** | The check had insufficient evidence to reach a result. |
| **No record** | The resolver returned no address for that IP version. A domain can operate with one address family. |
| **Observed** | The report records a selected API value for review. |

**Primus proofs passed the Base verifier** describes the signed evidence. It can appear alongside a DNSSEC warning or HTTP refusal. DNSSEC authenticates DNS data. Cloudflare’s filter covers threats it recognizes, and the certificate check describes the observed HTTPS connection. A domain can pass these checks and still host a scam. [Cloudflare filtering](https://developers.cloudflare.com/1.1.1.1/setup/) · [ICANN on DNSSEC](https://www.icann.org/resources/pages/dnssec-what-is-it-why-important-2019-03-05-en).

## Buy and recover a report

1. Enter a public hostname or full HTTPS URL. Source policy checks the URL and DNS destination before offering a quote. A filtering block at this stage stops checkout.
2. Review the address and price. Connect or fund a Base wallet through PULSE **Wallet & funding**. The x402 payment authorization is a wallet signature. A funding swap is its own wallet action.
3. Wait for AttestDNS to obtain and verify the required Primus proofs. If a proof worker is busy, the existing job shows a waiting status and keeps its original authorization within the authorized time window. When the proofs pass, the CDP facilitator settles native USDC and pays the settlement gas. A proof failure leaves the fee unsettled.
4. Open the completed report and download the original proofs. A returning browser tab can reopen the saved report. **History** gives wallet-owned access to earlier reports. The **Checked** time belongs to the original observation. **New report** starts a fresh quote.

An HTTPS refusal can be a finding in a completed report. When an agent requests specific API fields, preflight can return a recovery action before requesting payment. `review_website_report` means retry the verified domain report without the optional fields. `review_redirect` identifies an eligible same-origin destination for a new quote. `retry_quote` can include the provider's retry window. [Agent recovery guide](docs/AGENT_BUYER.md).

## System overview

```mermaid
flowchart TB
    Buyer["Browser with PULSE Wallet & funding"]
    Agent["API buyer or TermiX x402"]
    API["AttestDNS API · quote and job coordination"]
    Policy["Public HTTPS and DNS policy"]
    Store[("Durable journal · jobs, receipts, wallet history")]
    Worker["Primus Core 0.3.9 worker · WASM and ProxyTLS"]
    DNS["Cloudflare filtering DNS over HTTPS"]
    Source["Reviewed HTTPS source"]
    Direct["Pinned HTTPS client · certificate and HTTP observation"]
    Verify["AttestDNS proof policy and published Primus Base verifier"]
    CDP["CDP x402 facilitator · native USDC settlement on Base"]
    Report["One report · findings, evidence, proofs and payment"]

    Buyer --> API
    Agent --> API
    API <-->|"Quote, authorization and result"| Store
    API -->|"Preflight"| Policy
    Policy --> DNS
    API -->|"Authorized job · A and AAAA queries"| Worker
    Worker --> DNS
    Worker -->|"Optional selected JSON fields"| Source
    Worker -->|"Original attestations"| Verify
    API -->|"Live observation"| Direct
    Direct --> Source
    Verify -->|"All required proofs pass"| CDP
    CDP -->|"Confirmed transfer"| API
    API --> Report
    Report --> Buyer
    Report --> Agent
```

The two DNS attestations bind the exact resolver URL, question, recipient and job context. The SDK worker guards the response stream and the parent checks the returned signature, query, policy context and freshness. AttestDNS then calls the existing Primus Base contract at `0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE` without submitting a proof transaction. The report includes each verification block. The BaseScan payment link points to the separate USDC settlement. [Primus contracts](https://docs.primuslabs.xyz/enterprise/onchain-interaction/overview/) · [Ethereum read-call semantics](https://ethereum.github.io/execution-apis/api/methods/eth_call/).

The direct observer validates the hostname and certificate and connects to a screened public address. Primus handles the attested request through its standard ProxyTLS connection. The keyless resolver receives the public DNS question. Operator credentials stay on the server and outside report downloads. [Source policy](docs/DNS.md) · [Transport and proof checks](docs/TRANSPORT.md).

## Purchase and recovery workflow

```mermaid
sequenceDiagram
    participant User as Browser or agent
    participant API as AttestDNS
    participant State as Durable journal
    participant Primus as Primus Core
    participant DNS as Cloudflare filtering DNS
    participant Site as Reviewed HTTPS origin
    participant Verify as Primus verifier on Base
    participant Pay as CDP facilitator and Base USDC

    User->>API: Submit domain or URL and optional API fields
    API->>DNS: Screen public destination and DNS filter outcome
    opt Selected API data
        API->>Site: Check public JSON response compatibility
    end
    alt Preflight cannot offer a quote
        API-->>User: Explain the outcome before requesting payment
    else Eligible source
        API->>State: Record quote and exact request
        API-->>User: HTTP 402 with exact Base USDC terms
        User->>API: Same request and signed x402 authorization
        API->>Pay: Check authorization
        API->>State: Claim job and authorization
        loop A and AAAA
            API->>Primus: Request proof for the exact DNS question
            Primus->>DNS: Obtain the DNS reply in an attested session
            Primus-->>API: Return the original proof
            API->>Verify: Check the proof using Base state
            Verify-->>API: Verification result
        end
        alt Required DNS proofs pass
            opt Destination remains eligible
                API->>Site: Observe certificate and HTTP response directly
            end
            opt Selected API data
                API->>Primus: Attest the selected fields
                Primus->>Site: Read the scoped public API response
                Primus-->>API: Return the original data proof
                API->>Verify: Check the additional proof
            end
        end
        alt All required proofs pass
            API->>State: Persist the proof bundle before settlement
            API->>Pay: Settle and confirm the Base USDC transfer
            API->>State: Record confirmation and make the report available
            API-->>User: Report, original proofs and payment evidence
        else A required proof cannot be verified
            API->>State: Save the failed job
            API-->>User: Show the failure before settlement
        end
    end
    opt User reopens or resumes the same job
        User->>API: Present wallet session or job recovery token
        API->>State: Recover saved report or reconcile in-flight payment
        API-->>User: Saved findings or current status
    end
```

The journal binds a reviewed request and authorization to one job. Settlement recovery checks the existing payment, so a lost response can recover the same result. A wallet session gives access to its history. A recovery token grants access to one job and belongs in private storage. [Base workflow and recovery](docs/BASE_WORKFLOW.md).

## Agent API and marketplace

Use `POST https://attestdns.vercel.app/attestdns/api/verify` for the managed buyer flow. The standard x402 v2 service is `POST https://attestdns.vercel.app/attestdns/api/marketplace/report`. The public listing uses Base agent `attestdns.agent`, ERC-8004 token **1242402**. [TermiX service](https://www.agent.family/base/x402/cmy4jzsxi2phj1j01nka86j2v) · [Listing and discovery guide](docs/TERMIX.md).

BNB Smart Chain agents use `POST https://attestdns.vercel.app/attestdns/api/marketplace/bnb/report`. This endpoint quotes **0.01 USDT** through x402 v2 exact Permit2 when BNB is enabled. Primus proofs are verified on Base and payment settles on BNB. For a pending purchase, follow its returned `/marketplace/bnb/jobs/…` URLs with the recovery token. The web checkout uses Base USDC. [Live TermiX BNB listing](https://www.agent.family/x402/cmya7etpp0au6tm1li92wxveq) · [TermiX BNB setup](docs/TERMIX.md#bnb-smart-chain-x402)

```json
{
  "targetUrl": "https://example.com/",
  "recipient": "0x1111111111111111111111111111111111111111",
  "reportType": "website"
}
```

Use a real report recipient. The wire value `website` selects the Domain Security Report. Omitting it and sending `parsePath` or `claims` for a compatible JSON URL includes the selected API evidence in that same report. Review the `PAYMENT-REQUIRED` terms for exact x402, `eip155:8453`, native USDC, the merchant and your price cap. Standard marketplace buyers retain `accepted.extra` in the authorized retry. The managed buyer keeps its idempotency key and recovery capability.

| Endpoint | Result |
| --- | --- |
| `GET /attestdns/api/jobs/{id}` | Job state and recovery routes. |
| `GET /attestdns/api/jobs/{id}/report` | Findings and payment evidence as JSON, or Markdown with `?format=markdown`. |
| `GET /attestdns/api/jobs/{id}/receipt` | Original proof bundle. `domain.dnsProofs` contains the two attestations and their verification metadata. |

The standalone buyer checks both DNS proofs, any requested API proof and the matching native-USDC transfer. Its local journal supports recovery without the signer. [Full API contract](https://www.ai-pulse.tech/attestdns/api/openapi.json) · [Buyer CLI and library](docs/AGENT_BUYER.md).

## Live review evidence

| Example | Verified outcome |
| --- | --- |
| `x.com` | Both DNS proofs passed on Base. Cloudflare returned no block and DNSSEC authentication was unverified. [Original artifacts](docs/evidence/primus-domain-dns.json). |
| `cloudflare.com` | Both DNS proofs passed and both replies authenticated with DNSSEC. [Original artifacts](docs/evidence/primus-domain-dns.json). |
| `www.wikipedia.org` | A production 0.01 USDC purchase delivered two Base-checked DNS proofs. The direct connection observed a valid certificate and HTTP 403. The saved report reopened in the browser and shows **4 OK** and **2 Needs attention**. [Confirmed payment](https://basescan.org/tx/0x029af69efaf7c82b815a56c378c79ee960668ad66e0984dad3ddf79c52cc675b). |
| Cloudflare benign malware test hostname | Preflight returned the filtering block before issuing a payment challenge. [Cloudflare test documentation](https://developers.cloudflare.com/1.1.1.1/setup/#test-1111-for-families) · [Source checks](docs/DNS.md). |

Earlier qualification covers standalone purchases, PULSE funding, original receipt export and wallet history. [Browser evidence](docs/evidence/browser-base-x402.json) · [Standalone buyer evidence](docs/evidence/standalone-buyer-live.json).

## Source and local setup

The product lives under `apps/attestdns` in the PULSE workspace. This standalone repository is the public AttestDNS source. Use Node.js 22.

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm run typecheck
npm test
npm run build:vercel
npm run test:browser
```

Run `npm run dev` for the local API at `127.0.0.1:4200`, and `npm run dev:web` for the browser at `127.0.0.1:5182/attestdns/`. Set `PRIMUS_APP_ID_ATTESTDNS` and `PRIMUS_APP_SECRET_ATTESTDNS` in the server environment. The Vercel project also uses the configured CDP facilitator, Base RPC and durable KV. `ATTESTDNS_PRICE_USDC` is a decimal price converted internally to atomic units. `ATTESTDNS_PAYMENT_TIMEOUT_SECONDS=300` sets the quote and authorization window in seconds. [Environment template](.env.example) · [Configuration guide](docs/CONFIGURATION.md).

| Boundary | Implementation |
| --- | --- |
| Browser, status labels and wallet reuse | [Report UI](src/ui/main.tsx), [checkout and history](src/ui/useAttestDNS.ts), [shared report](src/shared/report.ts), [PULSE wallet](src/pulse/wallet.ts), [funding panel](src/pulse/SwapPanel.tsx). |
| URL policy and connection observations | [Source policy](src/server/sourcePolicy.ts), [DNS resolver](src/server/dohResolver.ts), [pinned HTTPS observer](src/server/sourcePreview.ts). |
| Primus execution and independent verification | [Domain proof composition](src/server/domainEvidence.ts), [proof engine](src/server/publicProofEngine.ts), [isolated worker](src/server/publicProofWorker.ts), [proof policy](src/server/proofPolicy.ts), [Base verifier](src/server/primusVerifier.ts). |
| x402, authorization and history | [Purchase routes](src/server/purchaseRoutes.ts), [job coordinator](src/server/attestationService.ts), [settlement](src/server/baseSettlement.ts), [journal](src/server/journalStore.ts), [wallet session](src/server/walletSession.ts). |
| Agent buyer | [Purchase and recovery](src/client/buyer.ts), [proof and payment verification](src/client/verifyReceipt.ts). |

Use `npm run check:env`, `npm run check:sources`, `npm run check:verifiers` and `npm run check:payments` for operator diagnostics. `npm run qualify:public` exercises the isolated, credentialed public-proof worker and can consume one Primus quota unit. [Proof architecture and limits](docs/PUBLIC_PROOF.md) · [Browser coverage](docs/BROWSER_E2E.md) · [PULSE reuse references](docs/PULSE_REUSE.json).
