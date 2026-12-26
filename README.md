# AttestDNS by PULSE x402

AttestDNS checks a public website's HTTPS connection for free and turns data from a public HTTPS API into a report backed by a Primus proof. In the [public app](https://ai-pulse.tech/attestdns/), paste a website or API address, preview available fields, choose a value or condition, and review the Base USDC fee. The completed report contains the findings, source address, observation time and proof. Open completed reports again from wallet history or download the report and original proof separately.

Agents can check a homepage at `POST /attestdns/api/source/check`, preview fields at `POST /attestdns/api/source/preview`, purchase through x402, and fetch `GET /attestdns/api/jobs/{id}/report` as JSON or with `?format=markdown`. The original receipt remains at `/jobs/{id}/receipt`. Reports and receipts use the same wallet history session or job recovery capability. See the [live API contract](https://www.ai-pulse.tech/attestdns/api/openapi.json), [agent buyer](docs/AGENT_BUYER.md) and [Base listing details](docs/TERMIX.md).

AttestDNS is the approved HTTPS attestation product powered by PULSE wallet/funding and x402 payments with Primus zkTLS. Submit a public HTTPS endpoint or a registered template, choose the field or condition to prove, review the disclosure and fee, and receive a verifiable receipt in the connected wallet's history.

The user selected AttestDNS as the product name. Product source lives in `apps/attestdns`, alongside `apps/thesisstamp`. The separate public GitHub repository supports Primus team assessment and carries the product and its integration contract. Implemented milestone evidence is maintained in [the 24-milestone plan](docs/MILESTONES.md).

## Current implementation

The free website check records the requested host, TLS certificate expiry, DNSSEC resolver status, HTTP response, and redirect host when available. A supported JSON response also opens the field picker. GitHub Status `$.status.description` and OKX server time `$.data[0].ts` both passed a live Primus proof and the independent Base verifier.

The public Base workflow is implemented: source and claim builder, PULSE wallet/funding drawer, reviewed USDC authorization, bounded Primus proof, independent existing Base verifier check, durable settlement/recovery, original receipt export and private wallet history. The complete API/unit suite passes **164 tests**, type checking and the browser build.

A real owner-approved purchase debited **0.01 USDC**, verified the original proof, confirmed the native-USDC authorization and transfer in Base transaction [0xfe384594...c72fd347](https://basescan.org/tx/0xfe384594dda5e803c9d64bf49a65d462d86c0a94543f4625f79889b8c72fd347), and reopened the receipt through wallet-signed history in a fresh API process. Buyer transaction count and ETH balance stayed unchanged. The approved test wallet held ETH; this is not a zero-ETH-balance acceptance claim. [Sanitized original evidence](docs/evidence/base-x402-purchase.json).

The same paid workflow also passed on the hosted Vercel API: original Primus signature, independent Base verifier, exactly 0.01 USDC settlement, zero buyer transactions, unchanged ETH and wallet-signed history. Transaction: [0x3855fe92...19abe73](https://basescan.org/tx/0x3855fe92945e97291df03959f6eeeb4bd609248ca822a03c2b355deda19abe73). [Sanitized hosted evidence](docs/evidence/hosted-base-x402.json). The verifier retries provider failures through a separately chain/code-checked fallback; a verifier rejection remains final.

The live public browser flow also passed: the PULSE funding panel swapped **0.00001 ETH for 0.014686 USDC**, then completed one **0.01 USDC** proof purchase, original JSON export, independent verification, reload recovery and signed private history. Funding transaction [0x80291d6c...b0e52ebc](https://basescan.org/tx/0x80291d6c88a9ab1595db3b6f5d75f40b51d08b657f7538df136359ffb0e52ebc); payment transaction [0xbedafafd...d155bd0f](https://basescan.org/tx/0xbedafafd0693a59f49959a2622a5b01599c966e7ba34959976c4cd7dd155bd0f). The funding swap used buyer ETH; the separate x402 payment used no buyer transaction and left ETH unchanged. [Original live browser evidence](docs/evidence/browser-base-x402.json).

The live landing description and genuine statistics appear immediately after their ThesisStamp counterparts. Both product URL forms work, the landing button opens the product, and the existing ThesisStamp screen still renders. [Public launch checks](docs/evidence/public-launch.json).

The configured `PRIMUS_APP_ID_ATTESTDNS` and `PRIMUS_APP_SECRET_ATTESTDNS` work with the Core SDK. No Developer Hub template ID is needed for this public Core flow. Authenticated browser sources and scoped agent connectors retain milestones 6 and 7; they are not advertised as available in the catalog. Additional payment chains remain deferred until requested.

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
flowchart LR
    User[PULSE browser user] --> UI[AttestDNS UI]
    UI --> Host[PULSE wallet, RPC and funding]
    UI --> API[AttestDNS API]
    Agent[Autonomous buyer agent] --> API
    API --> Store[Durable jobs, private receipts and payment journal]
    API --> Worker[Bounded Primus worker]
    Worker --> Source[Approved HTTPS source]
    API --> Facilitator[x402 facilitator]
    Facilitator --> PayChain[Selected payment chain]
    API --> Verifier[Independent Primus verifier]
```

PULSE provides its existing wallet and Wallet & funding components through an integration boundary. The product owns its URL/template form, reviewed claims, jobs and private receipts. The public server keeps Primus credentials server-side and requests the upstream source through the standard SDK. Registered authenticated browser sources and scoped agent credentials retain their own integration milestones and are not yet advertised as available.

## Request and payment workflow

```mermaid
sequenceDiagram
    participant Buyer as Browser or agent
    participant API as AttestDNS
    participant Store as Durable store
    participant Primus as Primus attestation
    participant Source as HTTPS source
    participant Pay as Facilitator
    Buyer->>API: Source URL/template and claims
    API-->>Buyer: Reviewed terms and HTTP 402
    Buyer->>API: Same request and payment authorization
    API->>Pay: Verify authorization
    API->>Store: Atomically claim request and authorization
    API->>Primus: Approved public request, selectors and job binding
    Primus->>Source: Attested TLS request
    Source-->>Primus: Source response
    Primus-->>API: Signed attestation
    API->>Store: Save independently checked proof
    API->>Pay: Settle the authorized fee
    API->>Store: Save settlement and completed receipt
    API-->>Buyer: Receipt or authenticated recovery URL
```

The initial qualified rail is native USDC on Base with an off-chain authorization and facilitator gas. Broader payment chains are deferred until the owner requests qualification. Catalog entries reflect qualified live rails. The payment chain and proof verifier chain are independent fields. Funding swaps and Gateway deposits retain their own explicit wallet approvals.

## Evidence and trust

Verify Primus's signature and the source, recipient, selectors, conditions, request context and freshness. Reveal and predicate operations run inside the selected attestation flow. Consumers choose the provider and policy they accept. A proof records source data during a session, with the selected SDK mode's documented assumptions.

For each private source, check the original signed request metadata and disclosed fields before making a receipt exportable. PULSE verifies wallet ownership for history access. On-chain publication requires an explicit disclosure decision because transaction calldata is public.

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

The public buyer client requires a buyer signer, reviewed merchant address, USDC cap and private journal. It uses no Primus, facilitator or server-storage secrets. Run `npm run build`, then `npm run buyer -- --help`. The CLI supports deliberate purchase with `--spend` and keyless recovery with `--resume`. [Setup, library signatures and recovery diagrams](docs/AGENT_BUYER.md).

The isolated live buyer spent exactly **0.01 USDC**, independently checked the original Primus signature, existing Base verifier and matching native-USDC transfer/authorization, and recovered the same receipt in a fresh process with no signing key. Buyer ETH and transaction count stayed unchanged. [Original buyer evidence](docs/evidence/standalone-buyer-live.json).

## Browser and deployment checks

`npm run dev:web` runs the claim builder at `http://127.0.0.1:5182/attestdns/`. `npm run build:vercel` builds the server and separate web output. `npm run test:browser` starts a local preview of the built UI and runs five installed-Chrome scenarios with ephemeral wallets and simulated providers: zero-ETH payment/signature rejection, export/history/account isolation, cancellation, network changes, funding readiness and lost-response recovery. [Coverage and recovery diagram](docs/BROWSER_E2E.md). The real funded API purchase is recorded separately in the evidence above.

Vercel hosts the product UI/API and keeps Primus, CDP, RPC and KV credentials in its environment. The browser reuses the deployed PULSE funding API and public wallet picker settings. The SDK uses WASM/ProxyTLS; installation ignores native build scripts. The existing CI performs credential-free checks only.
