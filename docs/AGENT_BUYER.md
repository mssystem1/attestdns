# Standalone AI-agent buyer

The buyer client uses the public AttestDNS API, a pinned merchant address, a USDC spend cap and a private recovery journal. New purchases require the buyer's own signer. Primus application credentials, facilitator credentials and server-storage credentials are unnecessary. Resume uses the saved journal without a signing key.

The buyer purchases one Domain Security Report on Base. A domain request uses `{"reportType":"website","targetUrl":"https://example.com/"}` and includes the required Primus DNS proofs and direct HTTPS observations. A request with `parsePath` or scoped `claims` adds selected public JSON API evidence to the same report. The buyer authorizes payment before execution, and AttestDNS settles after the required proofs pass.

## Recover from an unavailable data source

The data quote checks source compatibility before creating payment terms. Quote failures carry `paymentState: "not_requested"` and may include the source’s `upstreamStatus` and a structured `recovery` action. The standalone buyer exposes that information under `quoteFailure`.

| Action | Buyer decision |
| --- | --- |
| `review_website_report` | If domain evidence answers the question, quote the domain report for the same address using `reportType: "website"`. The report covers the signed DNS replies and direct HTTPS and HTTP observations. |
| `review_redirect` | Review the suggested HTTPS address on the same origin. Request a fresh quote for that address and the intended claim. |
| `retry_quote` | Review the original request again after the provider’s cooldown. Follow `Retry-After` when supplied. |

Use a separate journal when changing the URL or report type. For a data claim that requires access an upstream provider restricts, use an endpoint the provider has authorized and qualify it with both preflight and Primus. The original job and proof remain bound to their requested source.

## CLI

Install with Node.js 22 and build:

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm run build
npm run buyer -- --help
```

Create a local `.env.buyer` containing the buyer key and the merchant address you intend to pay. Keep this file out of Git and Vercel. The optional API base defaults to the public `www` endpoint, which avoids the site's apex-to-www redirect; the signed x402 resource remains the canonical `ai-pulse.tech` URI.

```dotenv
BUYER_EVM_PRIVATE_KEY=YOUR_LOCAL_BUYER_KEY
ATTESTDNS_BUYER_PAY_TO_ADDRESS=THE_MERCHANT_ADDRESS_YOU_REVIEWED
ATTESTDNS_BUYER_MAX_PRICE_USDC=0.05
ATTESTDNS_BUYER_API_BASE_URL=https://www.ai-pulse.tech/attestdns/api
```

Review the merchant address through the operator's published configuration or the exact 402 terms before pinning it. The client checks the pin; it does not silently adopt a different recipient from a challenge. The [live acceptance snapshot](evidence/standalone-buyer-live.json) records the merchant and fee used for that test.

The included request example proves a field in the product's public test record. The CLI defaults its receipt recipient to the buyer address; an explicit `recipient` in the request selects a different destination.

Every new purchase also includes the domain’s signed IPv4 and IPv6 DNS replies. Use `reportType: "website"` for the domain report or supply the selected API fields to include them in the same purchase. The buyer checks both original DNS proofs, any requested data proof and the matching Base settlement. The server verifies the required proofs before settling the authorized fee.

```sh
npm run buyer -- --env-file .env.buyer --request fixtures/buyer-request.json --journal .pulse/example-buyer.json --spend --output .pulse/example-receipt.json
```

`--spend` explicitly permits a new purchase within the configured cap. Price strings support up to six decimal places and convert exactly to native-USDC units. The default cap is 0.05 USDC per journal/purchase. Changing the merchant, request or cap of an existing journal is rejected. A deliberate new purchase uses a separate journal.

Recover the same purchase in a new process without an environment file or signer:

```sh
npm run buyer -- --journal .pulse/example-buyer.json --resume
```

Default output contains the job ID, fee, payment transaction and independent verification result. Receipt fields are written only when `--output` is supplied, and an existing output file is never overwritten. The journal contains private capabilities and may temporarily contain a signed payment authorization; it must not be published.

Add `--report-output .pulse/report.md` for Markdown findings, or choose a `.json` filename for structured evidence. The library returns `report` and independent payment `verification` for every settled job. A completed new purchase includes both original DNS attestations under `receipt.domain.dnsProofs` and any requested data proof. Archived jobs may have an earlier receipt shape. `--output` writes the receipt when present and the report otherwise. Direct API buyers can use `GET /attestdns/api/jobs/{id}/report` with the original recovery capability.

## Library interface

Product source is under `apps/attestdns/src/client` inside PULSE and `src/client` in the standalone checkout.

| File | Interface |
| --- | --- |
| `src/client/buyer.ts` | `createBuyerClient(options: BuyerOptions, dependencies = {})` returns `purchase(input: VerifyRequest)` and `resume()` |
| `src/client/journal.ts` | `createFileBuyerJournal(file: string): BuyerJournal` |
| `src/client/verifyReceipt.ts` | `verifyBuyerReceipt(state, receipt, options = {})` and `verifyBuyerPayment(state, receipt, rpcUrls)` |
| `src/client/contracts.ts` | Versioned journal/receipt schemas, stable `BuyerError.code`, `usdcAtomic(value: string)` |
| `src/client/cli.ts` | `runBuyerCli(args = process.argv.slice(2), environment = process.env)` |

The implementation reuses the existing shared request/job schemas, `canonicalSourceUrl`, `checkAttestationPolicy`, `verifySdkSignature`, `readVerifierConfiguration` and `verifyThroughPrimusContract`. It uses the established `@x402/core`/`@x402/evm` signer rather than implementing payment cryptography.

```ts
import { privateKeyToAccount } from "viem/accounts";
import { createBuyerClient } from "./dist/client/buyer.js";
import { createFileBuyerJournal } from "./dist/client/journal.js";

const signer = privateKeyToAccount(process.env.BUYER_EVM_PRIVATE_KEY);
const buyer = createBuyerClient({
  signer,
  expectedPayTo: process.env.ATTESTDNS_BUYER_PAY_TO_ADDRESS,
  maxPriceUSDC: "0.05",
  journal: createFileBuyerJournal(".pulse/my-buyer.json"),
});
// request must contain the HTTPS source, recipient and supported claims.
const result = await buyer.purchase(request);
```

## Request and recovery workflow

```mermaid
sequenceDiagram
    participant Buyer as Agent buyer
    participant File as Private journal
    participant API as AttestDNS API
    participant RPC as Independent Base RPC
    Buyer->>File: Save request, idempotency key and recovery capability
    Buyer->>API: Request current 402 terms
    API-->>Buyer: Exact fee, asset, merchant, resource and quote
    Buyer->>Buyer: Check cap, merchant, chain, token and expiry
    Buyer->>File: Save signing attempt and nonce
    Buyer->>Buyer: Sign only the reviewed native-USDC authorization
    Buyer->>File: Save exact authorization before submission
    Buyer->>API: Submit original request and authorization
    Note over Buyer,API: Lost response reuses this journal and authorization
    Buyer->>API: Poll / resume original job with capability
    API-->>Buyer: Report, payment evidence and original proofs
    Buyer->>RPC: Confirm matching USDC events
    Buyer->>Buyer: Check the original DNS proofs and any requested API proof
    Buyer->>RPC: Existing Primus verifier
    Buyer->>File: Save report or verified receipt; discard payment header
```

```mermaid
stateDiagram-v2
    [*] --> prepared: private request saved
    prepared --> signing: reviewed terms and nonce saved
    signing --> authorized: signed payload durably saved
    signing --> signing: interrupted signer requires explicit recovery
    authorized --> authorized: lost response or pending server work
    authorized --> completed: original receipt independently verified
    authorized --> terminal: original job failed or cancelled
    completed --> completed: keyless original-receipt verification
    terminal --> terminal: no automatic new purchase
```

The local journal uses exclusive process ownership and atomic, synced file replacement. A stale lock is reclaimed only after its recorded process is confirmed absent. Signing attempts are recorded before invoking the signer, so interrupted signing is not automatically repeated. Active-job Resume is safe under the server's execution lease and can recover abandoned proof work. Every resubmission carries the same authorization; no recovery path creates a new nonce automatically.

API and RPC redirects are not used to move recovery capabilities to another service. HTTP JSON is bounded to 256 KiB, requests have a deadline, and polling ends with `buyer_pending` while preserving recovery state. `timeoutMs` bounds a polling attempt; it does not turn an uncertain payment into a failed or refundable one. The default polling interval is 2.5 seconds.

Verification checks the exact source/recipient/selectors/conditions/context and original signature before sending selected proof fields to Base RPC. It calls the existing Primus verifier and requires successful native-USDC `Transfer` and `AuthorizationUsed` events matching the buyer, merchant, fee and saved nonce. Archived recovery verifies the original observation's time and context; it does not claim to fetch a new value.

## Evidence

The client tests use real local HTTP routes, ephemeral signers and explicitly simulated attestor/chain/provider state. They cover spend/recipient/asset/network/resource checks, redirects, nonce mismatches, interrupted signing, abandoned workers, invalid receipts and journal ownership. A separate test verifies the original live Primus signature without app credentials.

The owner-approved live acceptance used only `TEST_WALLET_ADDRESS` in an isolated buyer process. It spent exactly 0.01 USDC, made no buyer transaction, left buyer ETH unchanged and independently verified the proof, verifier contract and USDC authorization. A fresh process reopened the same journal with no signing key and no Primus/facilitator/storage credentials. [Original receipt and acceptance evidence](evidence/standalone-buyer-live.json).
