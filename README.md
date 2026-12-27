# AttestDNS by PULSE x402

AttestDNS sells one domain security report. Enter a public domain or HTTPS address to see Cloudflare’s malware and phishing screen, DNSSEC authentication, and the observed HTTPS connection. Primus signs the DNS replies and AttestDNS checks the original proofs with the Base verifier before settling the fee in native USDC.

[Open AttestDNS](https://ai-pulse.tech/attestdns/) · [TermiX Base marketplace](https://www.agent.family/base/x402/cmy4jzsxi2phj1j01nka86j2v) · [OpenAPI](https://www.ai-pulse.tech/attestdns/api/openapi.json) · [Agent buyer guide](docs/AGENT_BUYER.md)

## What a report contains

| Finding | Evidence |
| --- | --- |
| **Malware and phishing screen** | Primus attests the exact IPv4 and IPv6 replies from Cloudflare’s filtering DNS resolver. The report shows a block, no block reported, or an inconclusive result. |
| **DNSSEC authentication** | The signed DNS replies carry the resolver’s DNSSEC authentication flags. The report shows whether both lookups authenticated. |
| **HTTPS and HTTP** | AttestDNS records the observed certificate validity, fingerprint, expiry and HTTP response using its direct pinned connection. |
| **Optional provider data** | Agents can include selected data from a compatible public JSON API in the same report. Primus signs the selected fields or conditions. |
| **Payment and export** | Confirmed Base USDC payment, readable findings, evidence JSON, the original Primus proof bundle and wallet-owned history. |

### Interpret the result

The report shows a count of findings by status. **OK** means an individual check passed. **Needs attention** marks limited evidence or access, such as an unauthenticated DNS reply, a redirect or HTTP 403. **Issue found** marks an observed problem. **Unknown** means the available evidence fell short. **No record** identifies a DNS lookup with no address for that IP version. **Observed** labels an API value reported for review. The Markdown report includes the same labels.

- **Malware and phishing screen.** The existing Cloudflare DNS filter reports whether the hostname was blocked at lookup. A successful report can say the filter returned no block. It cannot identify previously unknown scams. A DNS block during preflight stops the quote.
- **DNSSEC authentication.** An authenticated reply passed the resolver's signature validation. An unverified reply lacks that assurance. A DNSSEC result describes the DNS answer and gives no verdict about the operator or page content.
- **Primus proofs.** The report shows **Primus proofs passed the Base verifier**, the verifier contract, the check blocks and the original proofs. The contract calls are read-only. The BaseScan payment link records the USDC settlement. [Primus verifier deployments](https://docs.primuslabs.xyz/enterprise/onchain-interaction/overview/) · [Ethereum call semantics](https://ethereum.github.io/execution-apis/api/methods/eth_call/).

The DNS filter observation is saved with new reports. Older reports show their recorded DNS and TLS findings. [DNS screening details](docs/DNS.md).

## Buy a report

1. **Enter the address.** Enter a public domain or HTTPS URL. Source policy screens the address before checkout. Agents can optionally include selected fields from a compatible public JSON API.
2. **Review the price.** The app shows the exact URL, requested findings, wallet and fee. The live price is **0.01 native USDC on Base per report**. Source policy and data compatibility run before the data quote.
3. **Authorize once.** Use PULSE Wallet & funding to connect or add USDC. The buyer signs the x402 authorization. CDP settles the fee after the required proofs pass the Base verifier. A failed proof leaves the authorization unsettled.
4. **Open the findings.** After Base confirms payment, read the complete report, download the evidence or reopen it from wallet history.

### When a provider refuses, redirects or is busy

A provider can respond over valid TLS and still decline an API request. A rejected data quote returns `paymentState: "not_requested"`, the provider's HTTP status when known, and a recovery action when one is available.

| Situation | Recovery action | Buyer choice |
| --- | --- | --- |
| Access refused, incompatible content or redirect with no eligible destination | `review_website_report` | Review the same domain report without the optional API fields. Choose an authorized API address if you need those fields. |
| Redirect to a clean path on the same HTTPS origin | `review_redirect` | Review the proposed destination and request a fresh quote there with the same data selection. |
| Provider throttling, timeout response or service error | `retry_quote` | Request a fresh quote later. A valid provider `Retry-After` is carried in the response and shown to the buyer. |

Both documented Bybit global mainnet API hosts returned HTTP 403 from the deployed worker during testing. The domain report can record the refusal alongside signed DNS evidence. Optional API data requires an endpoint that permits the request and returns compatible data. [Bybit integration guide](https://bybit-exchange.github.io/docs/v5/guide) · [Bybit HTTP error codes](https://bybit-exchange.github.io/docs/v5/error).

## Live evidence

The unified DNS service produced and verified both address-family proofs for `x.com` and `cloudflare.com`. Cloudflare reported no threat block for either. Its replies were DNSSEC-authenticated for `cloudflare.com` and unverified for `x.com`. The four original artifacts were verified on Base without buyer payments. [Signed DNS evidence](docs/evidence/primus-domain-dns.json).

A real hosted purchase debited **0.01 USDC**, verified the original Primus signature with the existing Base verifier, and reopened the receipt through wallet-signed history. The buyer's ETH balance and transaction count stayed unchanged. [Hosted purchase evidence](docs/evidence/hosted-base-x402.json) · [Base settlement](https://basescan.org/tx/0x3855fe92945e97291df03959f6eeeb4bd609248ca822a03c2b355deda19abe73).

The live public browser flow also passed: the PULSE funding panel swapped **0.00001 ETH for 0.014686 USDC**, then completed one **0.01 USDC** proof purchase, original JSON export, independent verification, reload recovery and signed private history. Funding transaction [0x80291d6c...b0e52ebc](https://basescan.org/tx/0x80291d6c88a9ab1595db3b6f5d75f40b51d08b657f7538df136359ffb0e52ebc); payment transaction [0xbedafafd...d155bd0f](https://basescan.org/tx/0xbedafafd0693a59f49959a2622a5b01599c966e7ba34959976c4cd7dd155bd0f). The funding swap used buyer ETH; the separate x402 payment used no buyer transaction and left ETH unchanged. [Original live browser evidence](docs/evidence/browser-base-x402.json).

The live landing description and genuine statistics appear immediately after their ThesisStamp counterparts. Both product URL forms work, the landing button opens the product, and the existing ThesisStamp screen still renders. [Public launch checks](docs/evidence/public-launch.json).

The launch covers public sources and Base payments. Primus Core uses the product's configured App ID and secret with a prepared public request. [Public proof service](docs/PUBLIC_PROOF.md) · [Implementation milestones](docs/MILESTONES.md).

[Runtime, payment and recovery guide](docs/BASE_WORKFLOW.md) | [UI specification](docs/UX.md) | [24 milestones](docs/MILESTONES.md).

## Local API development

Use Node.js 22. From `apps/attestdns` in PULSE, or from the root of the separate product checkout, install and run the same package.

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm run typecheck
npm run check:env
npm run check:verifiers
npm run check:sources
npm test
npm run build
npm run dev
```

On Windows PowerShell, use `npm.cmd` when the machine's script execution policy blocks `npm.ps1`. The API binds to `127.0.0.1:4200` by default. Free routes are `/healthz`, `/catalog` and `/openapi.json`. The versioned OpenAPI contract documents the paid `/verify` workflow and wallet-owned recovery/history interfaces. Runtime capability flags identify configured services. Source and payment qualification precede exposing a paid rail.

The Primus dependency is pinned to Core SDK 0.3.9. The initial install skips native-addon install scripts. Headless proof qualification uses the SDK's WASM backend in milestone 4. Run the dedicated qualification before enabling a live endpoint.

The product declares `tslib` as a runtime dependency because Core SDK 0.3.9 imports it while listing it only as a development dependency. Standalone CI checks the complete SDK import and verifies the public proof artifacts without Primus credentials.

`npm run qualify:public` exercises the reusable public GET/reveal service used by API job orchestration. It checks fresh source policy, job/request context, guarded response, parent signature/disclosure policy and the existing Base verifier, then requires a modified-data revert. It consumes at most one Primus project quota unit per invocation and makes no buyer payment or wallet transaction. [Service signatures, resource limits and workflow](docs/PUBLIC_PROOF.md) explain how subsequent payment/job milestones call it.

Configure `PRIMUS_APP_ID_ATTESTDNS` and `PRIMUS_APP_SECRET_ATTESTDNS` in the workspace `.env` when developing inside PULSE, or in this product's `.env` for a standalone checkout. Process environment values take precedence, followed by the product `.env`, then the PULSE workspace `.env`. AttestDNS loads an explicit configuration allowlist and never falls back to another product's Primus project. `npm run check:env` reports presence and format without printing credentials. Use `ATTESTDNS_HOST` and `ATTESTDNS_PORT` for the API bind address and port. A valid credential format is distinct from a successful live attestation.

Production follows PULSE and ThesisStamp's Vercel deployment pattern. Set `PRIMUS_APP_ID_ATTESTDNS` and `PRIMUS_APP_SECRET_ATTESTDNS` as server-side environment variables on the Vercel project serving AttestDNS. Keep both out of client bundles and GitHub Actions. The agreed product URL is `https://ai-pulse.tech/attestdns/`; its landing-page description goes immediately below ThesisStamp's description, with its statistics below ThesisStamp's statistics. The public route is deployed, including both `/attestdns` and `/attestdns/`. The landing description is immediately below ThesisStamp and its genuine activity block is immediately below ThesisStamp activity.

`.env.example` includes existing Primus enterprise verifier addresses for Base, Arbitrum and X Layer, plus the matching PULSE backend RPC names. `ATTESTDNS_VERIFIER_NETWORKS=base` selects the initial candidate. `npm run check:verifiers` checks the RPC chain ID and contract bytecode. It submits no transaction and reports proof acceptance separately. Configuring an address does not automatically list it as a qualified verifier.

The operator-only `npm run qualify:primus` command runs one SDK proof against the [public JSONPlaceholder test record](https://jsonplaceholder.typicode.com/todos/1). It uses the product's Primus credentials and may consume one Primus project quota unit. The command applies source policy before SDK initialization and again immediately before attestation, supplies the prepared request, and binds its hash/policy revision in signed context. It checks source/recipient/selectors/context/freshness/disclosure and SDK signature, calls the existing Base verifier, and requires a modified-data negative control to revert. `-- --predicates` tests equality/threshold assertions. `-- --false-predicates` checks that unmet assertions return `00104` without an attestation. `-- --ecdsa` selects the documented ECDSA TLS cipher. The backend is WASM/ProxyTLS.

Source preparation uses a fixed keyless Cloudflare filtering DoH API independently of Primus. `npm run check:sources` checks the actual default source policy against signed, blocked and broken-DNSSEC public test names without attestation credentials, source-page fetches, payments or transactions. [DNS policy, limits and evidence](docs/DNS.md) distinguish source screening from enforcement on Primus's remote connection. The owner-directed demo is Base-only; additional payment chains follow on request. [Base demo review](docs/BASE_DEMO_REVIEW.md) records SDK fee/gas differences and the rejected Sandbox proposal.

The qualification worker's stdout and stderr are isolated so vendor logs cannot expose credentials. Original public test artifacts are saved under ignored `.pulse/qualification/`. Reviewed public copies are [reveal evidence](docs/evidence/primus-public-reveal.json) and [predicate evidence](docs/evidence/primus-public-predicates.json). This operator test does not qualify arbitrary-source destination enforcement or replace browser/API end-to-end tests.

The qualification command also requires the actual Primus HTTP stream to pass `HttpResponseGuard`. It checks HTTP 200, JSON content type, unambiguous message framing, identity encoding and bounded complete JSON before accepting a proof. Default limits are 16 KiB headers, 512 KiB body, 1 MiB wire data, 8,192 stream chunks, JSON depth 32 and 20,000 property names. A response-policy violation stops the isolated process. [Live guarded response evidence](docs/evidence/primus-http-response.json) includes the original independently verified proof and policy metadata, with no raw source headers or unrelated body fields. HTTP policy metadata is an observation by the service, separate from the original signed Primus artifact.

Core SDK 0.3.9 uses empty `parseType` strings in these signed artifacts. Reveal values appear in `data`. Successful equality and threshold assertions are carried in signed `attConditions`, with `data` equal to `{}`. The product's policy validator checks that exact representation. It does not invent boolean data fields or edit the signed artifact. Receipt exports require exact selectors, context, lifetime, signed request metadata, condition operators/values and disclosure keys.

[Configuration ownership](docs/CONFIGURATION.md) maps PULSE's actual facilitator, RPC, payment and persistence variables to milestones 8, 9, 13 and 19–22. The standalone product now loads explicit Base payment candidate settings and shared CDP provider credentials. `npm run check:payments` checks Base/native USDC and authenticated facilitator support without submitting a buyer payment or enabling a paid rail. It passed against the real provider; real Base quote execution, settlement, durable persistence and wallet recovery now pass. The distinct zero-ETH-balance test remains unexecuted. Other payment adapters retain their milestone gates. [Contract requirements](docs/CONTRACTS.md) distinguishes existing Primus verification from optional consumer-specific sponsored publication.

Configure the fee in real USDC with `ATTESTDNS_PRICE_USDC=0.01`. The app converts it exactly to atomic units internally. `ATTESTDNS_PAYMENT_TIMEOUT_SECONDS=300` means a five-minute quote/payment authorization expiry; this setting remains in seconds.

## Separate repository export

The public product repository is [mssystem1/attestdns](https://github.com/mssystem1/attestdns). Export product source from the PULSE app folder into a local checkout of that repository with the allowlisted exporter.

```sh
npm run export -- --destination /path/to/attestdns-checkout
```

The exporter includes source, documentation, build configuration, CI and the dependency lock. Credentials, dependency trees and generated build output stay out of the export. PULSE integration source paths in this README refer to the main PULSE repository.

## System overview

```mermaid
flowchart TB
    Browser["AttestDNS browser"] --> API["AttestDNS API on Vercel"]
    Browser <-->|"Connect, check balances, fund USDC"| Wallet["PULSE Wallet and funding"]
    Agent["Agent or TermiX buyer"] --> API
    API --> Policy["URL, DNS and public IP screening"]
    Policy --> DNS["Cloudflare filtering DNS API"]
    Policy --> Direct["Pinned direct HTTPS client"]
    API <-->|"Quotes, jobs, payment journal, reports"| Store[("Durable store")]
    Verify -->|"Required proofs passed"| CDP["CDP x402 facilitator"]
    CDP --> Base["Base native USDC"]
    Base -->|"Transfer and authorization confirmation"| API
    API -->|"HTTPS observation"| Direct
    API -->|"DNS evidence and optional API fields"| Worker["Isolated Primus Core 0.3.9 worker"]
    Direct --> Source["Requested public HTTPS origin"]
    Worker --> Relay["Primus ProxyTLS and WASM"]
    Relay --> DNS
    Relay -->|"Optional API fields"| Source
    Worker --> Verify["Proof policy and independent Primus verifier on Base"]
    Verify --> API
    API -->|"Report and wallet history"| Browser
    API -->|"Report or recoverable job"| Agent
```

PULSE provides wallet connection, chain and balance handling, funding and the payment-signing flow. AttestDNS manages the source policy, quotes, durable jobs, evidence and private history. Direct HTTPS requests validate the hostname and certificate and use a vetted public IP. Primus handles its own standard ProxyTLS connection. The app screens the requested source before submitting it to the SDK and validates the original signed result. [DNS policy](docs/DNS.md) · [Transport responsibilities](docs/TRANSPORT.md).

## Purchase and report workflow

```mermaid
sequenceDiagram
    participant Buyer as Browser or agent
    participant API as AttestDNS
    participant Store as Durable store
    participant Source as HTTPS source
    participant DNS as Cloudflare filtering DNS
    participant Pay as CDP and Base
    participant Primus as Primus SDK
    participant Verifier as Base verifier
    Buyer->>API: Submit source and requested report
    API->>API: Screen URL, DNS and public IPs
    opt Selected API fields requested
        API->>Source: Pinned GET and JSON compatibility preflight
    end
    alt Source fails quoting
        API-->>Buyer: Payment not requested, provide recovery when available
    else Source is eligible
        API->>Store: Save quote and bind the job to exact terms
        API-->>Buyer: HTTP 402 and reviewed payment terms
        Buyer->>API: Same request and signed authorization
        API->>Pay: Verify EIP-3009 authorization
        API->>Store: Atomically claim job and authorization
        API->>Primus: Prepare and attest the A and AAAA queries
        Primus->>DNS: Fetch the exact requested DNS replies
        Primus-->>API: Return the signed DNS proofs
        API->>Verifier: Check each original proof
        opt Eligible HTTPS address
            API->>Source: Observe the certificate and response
        end
        alt All required proofs verified
            API->>Pay: Settle USDC and confirm the matching Base transfer
            API->>Store: Save findings, proofs and confirmed payment
            API-->>Buyer: One report and private recovery
        else Proof unavailable
            API->>Store: Save the failed job
            API-->>Buyer: Verification stopped before settlement
        end
    end
```

Settlement retries use the same durable job and authorization. A changed source requires a fresh quote. A wallet-signed history session grants access to that wallet's reports. A job recovery capability grants access to its specific job and should be stored privately. [Payment and recovery](docs/BASE_WORKFLOW.md) · [Browser verification](docs/BROWSER_E2E.md).

## Evidence and trust

Verify Primus's signature and the source, recipient, selectors, conditions, request context and freshness. Reveal and predicate operations run inside the selected attestation flow. Consumers choose the provider and policy they accept. A proof records source data during a session, with the selected SDK mode's documented assumptions.

AttestDNS checks the original signed request and selected fields before releasing the proof bundle. The DNS artifacts attest Cloudflare’s replies. HTTPS observations describe AttestDNS’s direct connection. The Base verifier uses read-only calls. Older reports retain the evidence recorded when purchased. [Evidence policy](docs/EVIDENCE.md).

[Milestone 3](docs/MILESTONES.md#3-safe-https-fetching-for-caller-supplied-urls) covers application URL/IP/DNS screening, credential isolation, source suspension and bounded SDK response processing. The owner approved removing custom pinning of Primus's remote connection and native-MPC/Sandbox infrastructure. [Source and SDK checks](docs/TRANSPORT.md) record that responsibility boundary and the real proof evidence. Standard Primus attestation proceeds without waiting for a custom relay interface.

## PULSE reuse references

| Concern | Existing PULSE implementation |
| --- | --- |
| Connection and x402 authorization | `apps/web/src/wallet.ts`: `connectWallet`, `getInjectedProvider`, `createWalletPaidFetch` |
| Chain selection and balances | `apps/web/src/networks.ts`: `switchWalletNetwork`, `fetchNetworkBalances`, `fetchArcGatewayBalanceAtomic` |
| Wallet & funding | `apps/web/src/SwapPanel.tsx`: `SwapPanel`, with `ArcGatewayFundingPanel` and `RobinhoodFunding` |
| Waiting UI | `apps/web/src/PaidReportProgress.tsx`, `reportProgress.ts` |
| Agent payment transport | `packages/buyer/src/index.ts`: `createPaidFetch` |
| Settlement providers | `packages/payments/src` and the API Circle/Robinhood runtime journals |
| Private wallet access | `apps/api/src/reportHistoryAuth.ts`, `apps/web/src/ReportHistory.tsx` |
| Primus request and proof checks | `apps/api/src/setupVerificationWorker.ts`: `scoreProof` |
| Verifier ABI and source/context checks | `packages/contracts/contracts/IPrimusZKTLS.sol`, `PulseSetupVerificationRegistryV1.sol` |
| Subpath deployment | `apps/thesisstamp/src/site.ts`, `scripts/thesisstamp-vercel-routes.mjs` |

## External interface references

- [Primus Core SDK usage](https://github.com/primus-labs/skills/blob/main/primus-zktls-core-sdk/references/usage-guide.md)
- [Primus browser production flow](https://github.com/primus-labs/zktls-demo/blob/main/production-example/client/src/primus.js)
- [Primus attestation structure](https://docs.primuslabs.xyz/enterprise/attestation-structure/)
- [Primus TLS modes](https://docs.primuslabs.xyz/primus-network/tech-intro/)
- [x402 HTTP protocol](https://docs.x402.org/core-concepts/http-402)
- [x402 exact EVM scheme](https://github.com/coinbase/x402/blob/main/specs/schemes/exact/scheme_exact_evm.md)
- [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
- [TermiX network configuration](https://docs.termix.ai/aacp/network)
- [TermiX receipt/artifact delivery](https://docs.termix.ai/api-reference/orders)

## Standalone agent buyer

Agents can purchase through `POST /attestdns/api/verify` or the standard v2 resource at `POST https://attestdns.vercel.app/attestdns/api/marketplace/report`. Send `targetUrl` and the report wallet address as `recipient`. Use the existing `reportType: "website"` parameter for the domain report, or provide `parsePath` or `claims` to include selected data from an eligible API in that report. Retrieve `GET /attestdns/api/jobs/{id}/report` as JSON or Markdown. A wallet history session or job recovery capability also grants access to `/jobs/{id}/receipt` for the proof bundle. [Live API contract](https://www.ai-pulse.tech/attestdns/api/openapi.json).

The discoverable Base agent is `attestdns.agent`, ERC-8004 token **1242402**. The public TermiX x402 service lists the product, merchant and purchase endpoint. [TermiX registration and discovery](docs/TERMIX.md).

The public buyer client requires a buyer signer, reviewed merchant address, USDC cap and private journal. It uses no Primus, facilitator or server-storage secrets. Run `npm run build`, then `npm run buyer -- --help`. The CLI supports deliberate purchase with `--spend` and keyless recovery with `--resume`. [Setup, library signatures and recovery diagrams](docs/AGENT_BUYER.md).

The isolated live buyer spent exactly **0.01 USDC**, independently checked the original Primus signature, existing Base verifier and matching native-USDC transfer/authorization, and recovered the same receipt in a fresh process with no signing key. Buyer ETH and transaction count stayed unchanged. [Original buyer evidence](docs/evidence/standalone-buyer-live.json).

## Browser and deployment checks

`npm run dev:web` runs the app at `http://127.0.0.1:5182/attestdns/`. `npm run build:vercel` builds the server and frontend. `npm run test:browser` runs installed-Chrome scenarios for a zero-ETH buyer, evidence export, a paid website refusal report, wallet history, cancellation, network changes, funding and recovery. [Coverage and recovery diagram](docs/BROWSER_E2E.md).

Vercel hosts the product UI/API and keeps Primus, CDP, RPC and KV credentials in its environment. The browser reuses the deployed PULSE funding API and public wallet picker settings. The SDK uses WASM/ProxyTLS; installation ignores native build scripts. The existing CI performs credential-free checks only.
