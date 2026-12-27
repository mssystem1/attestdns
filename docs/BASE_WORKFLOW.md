# Base purchase and recovery

AttestDNS runs at `https://ai-pulse.tech/attestdns/`. Vercel hosts the browser and API for one domain security report. The browser reuses the PULSE wallet, Base network switch and funding panel. Each new purchase uses the standard Primus Core SDK 0.3.9 WASM/ProxyTLS path, the published Primus verifier on Base and native USDC settlement through CDP.

## System overview

```mermaid
flowchart LR
    Browser["Browser and PULSE funding"] --> API["AttestDNS API on Vercel"]
    Agent["Agent buyer or TermiX x402"] --> API
    API <-->|"Quote, job and receipt"| KV[("Private job journal")]
    API --> Policy["Public HTTPS and DNS preflight"]
    API -->|"Authorized job"| Worker["Primus Core WASM worker · ProxyTLS"]
    Worker --> DNS["Cloudflare filtering DNS · A and AAAA"]
    Worker -->|"Optional selected fields"| Site["Reviewed HTTPS source"]
    API --> Direct["Pinned HTTPS connection · certificate and response"]
    Direct --> Site
    Worker --> Verify["Original proof checks and existing Base verifier"]
    Verify -->|"All required proofs pass"| CDP["CDP · native Base USDC settlement"]
    CDP -->|"Confirmed transfer"| Receipt["One report · findings, proof and payment"]
    Direct --> Receipt
```

The source gate runs before quoting and checks the destination again before a direct observation. That connection uses a screened address. Primus uses its standard ProxyTLS transport and supplies the response stream to the HTTP/JSON guard. The parent checks the job binding, original signature and requested data before calling the verifier. [Source policy](DNS.md) · [Transport and proof checks](TRANSPORT.md).

## Configuration

| Setting | Meaning |
| --- | --- |
| `PRIMUS_APP_ID_ATTESTDNS`, `PRIMUS_APP_SECRET_ATTESTDNS` | Server-only credentials for the working Core SDK path |
| `ATTESTDNS_ENABLED_NETWORKS=base` | Explicit initial payment rail |
| `ATTESTDNS_PAY_TO_ADDRESS` | Explicit native-USDC payment recipient |
| `ATTESTDNS_PRICE_USDC=0.01` | Editable human-readable USDC fee; converted exactly to 10,000 atoms internally |
| `ATTESTDNS_PAYMENT_TIMEOUT_SECONDS=300` | Quote/payment authorization expiry, in seconds |
| `ATTESTDNS_PUBLIC_ORIGIN=https://ai-pulse.tech` | Canonical x402 resource and wallet challenge origin |
| `BASE_RPC_URL`, `BASE_RPC_FALLBACK_URL` | Existing server RPC configuration |
| `CDP_FACILITATOR_URL`, `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET` | Existing PULSE CDP transport and server authentication |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Existing durable service, isolated product keys |
| `VITE_API_URL` | Existing PULSE funding API origin; public browser setting |
| `VITE_REOWN_PROJECT_ID`, `VITE_FEATURE_WALLET_APPKIT` | Existing public PULSE wallet picker settings |

Use `.env.example` as the deployment inventory. Set production variables in the AttestDNS Vercel project. Wallet private keys belong to the buyer's wallet or local acceptance harness; they are not application deployment variables. The server does not inherit another PULSE product's Primus credentials or implicitly enable its payment recipient.

The runtime advertises a paid rail only after checking the configured Base chain, native-USDC support, authenticated CDP support, Primus settings, verifier configuration and durable storage. It has no production memory fallback and no free unauthenticated proof endpoint.

## Purchase sequence

```mermaid
sequenceDiagram
    participant Buyer as Browser / agent
    participant API as AttestDNS
    participant DB as Durable journal
    participant CDP as CDP facilitator
    participant Primus as Primus SDK
    participant Base as Existing Base contracts
    Buyer->>API: POST verify + stable idempotency key + recovery token
    API->>API: Validate source, fields and policy binding
    API->>DB: Save immutable quote and capability digest
    API-->>Buyer: 402 PAYMENT-REQUIRED + reviewed quote
    Buyer->>Buyer: Review 0.01 USDC and sign EIP-3009 authorization
    Buyer->>API: Same request, quote and PAYMENT-SIGNATURE
    API->>CDP: Verify authorization
    API->>DB: Atomically claim authorization identity and job
    API-->>Buyer: 202 job and recovery reference
    API->>DB: Acquire execution lease
    loop A and AAAA
        API->>Primus: Prove the exact Cloudflare DNS question and reply
        Primus-->>API: Original attestation
        API->>Base: Check signature with the Primus verifier via eth_call
    end
    opt Both DNS proofs pass
        API->>API: Record direct HTTPS and HTTP observations when permitted
        opt Buyer requested public API data
            API->>Primus: Attest the selected fields with the same job context
            Primus-->>API: Original data attestation
            API->>Base: Check the additional proof
        end
    end
    alt All required proofs pass
        API->>DB: Save findings and proof bundle
        API->>CDP: Settle the same authorization
        CDP->>Base: Native USDC transfer with facilitator-funded gas
        API->>Base: Match authorization and transfer receipt logs
        API->>DB: Record confirmation and make the report available
        Buyer->>API: Recover or download the report
        API-->>Buyer: Report, original proofs and Base payment
    else Required proof failed
        API->>DB: Record the failed job before settlement
        API-->>Buyer: Explain the failure without settling
    end
```

The buyer signs an EIP-3009 payment authorization, and CDP submits the native-USDC settlement transaction. A PULSE funding swap, when needed, is a wallet transaction with gas. The configured Primus project generates the proofs. The existing Base verifier is called through a read-only RPC and the report records its verification blocks.

## API usage

The canonical prefix is `/attestdns/api`. Create a random 16–128 character `Idempotency-Key` and a 32-byte base64url `PULSE-RECOVERY-TOKEN` before purchase. Keep both through retries. The token is a private job capability and must not appear in URLs, analytics or public logs.

```http
POST /attestdns/api/verify
Content-Type: application/json
Idempotency-Key: <stable random request identifier>
PULSE-RECOVERY-TOKEN: <43-character base64url capability>

{
  "targetUrl": "https://provider.example/api/record",
  "claims": [{"name":"status","path":"$.status","operation":"equals","value":"READY"}],
  "recipient": "0x1111111111111111111111111111111111111111"
}
```

Inspect the 402 `PAYMENT-REQUIRED` terms before signing: x402 v2, `exact`, `eip155:8453`, native USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, reviewed recipient, atomic amount, lifetime and canonical resource `https://ai-pulse.tech/attestdns/api/verify`. Use the established `@x402/core` client and `@x402/evm/exact/client` signer. Resubmit the identical JSON and headers, adding `ATTESTDNS-QUOTE` and `PAYMENT-SIGNATURE`. The supplied idempotency and capability headers are required for standard client wrappers to recover the same purchase.

| Endpoint | Result |
| --- | --- |
| `GET /catalog` | Currently qualified operations, source modes and payment/verifier networks |
| `POST /verify` | 402 reviewed terms or 202 durable job |
| `GET /jobs/:id` | Authorized job stage and safe error |
| `POST /jobs/:id/resume` | Continue the same claimed job; no new authorization |
| `DELETE /jobs/:id` | Cancel before settlement begins |
| `GET /jobs/:id/report` | Completed report, evidence and payment reference as JSON or Markdown |
| `GET /jobs/:id/receipt`, `GET /receipts/:id` | Original DNS proof bundle, any requested API proof and confirmed payment for completed new purchases |
| `POST /auth/challenge` | Single-use domain-bound wallet history message |
| `POST /auth/session` | Verify wallet signature and issue expiring bearer session |
| `GET /history?cursor=...` | Private, verified-payer-owned cursor page |
| `GET /stats` | Aggregate completed attestations, distinct payers and source hosts |

Read jobs with their recovery header or an authorized wallet session. Private history requires the wallet session. The receipt recipient does not become the payer or history owner. No claimed address in arbitrary headers grants access. Payment payloads, provider secrets and capability digests are never returned in job summaries.

## Durability and privacy

```mermaid
stateDiagram-v2
    [*] --> payment_authorized
    payment_authorized --> proving
    payment_authorized --> failed: authorization expired
    payment_authorized --> cancelled
    proving --> verifying
    verifying --> proving: more required evidence
    proving --> failed: required proof unavailable
    verifying --> failed: proof verification failed
    verifying --> settling: save verified evidence
    settling --> reconciling: settlement response is uncertain
    reconciling --> settling: same original authorization only
    settling --> completed: confirmed payment saved
    reconciling --> completed: existing payment recovered
```

The journal atomically claims a token authorization by network, asset, payer and nonce. Revision checks and leases prevent duplicate work. The proofs and settlement checkpoint persist before contacting CDP. Recovery checks native-USDC `AuthorizationUsed` and matching `Transfer` logs from that Base block and verifies the transaction receipt. A confirmed payment and the original report survive a worker restart. Earlier jobs retain the settlement order of their original quotes.

Wallet challenges expire after five minutes and are consumed atomically, including rejected signatures. History sessions expire after fifteen minutes. Challenge text states the origin and limited purpose. Bearer tokens are hashed in storage. The UI clears wallet-specific history, receipt and quote state on account change. Device recovery stores only wallet-scoped job capabilities in session storage, not credentials or source response bodies. Jobs retain their private artifacts for one year; quotes and sessions have short independent TTLs. Aggregate counts retain only completion identifiers and distinct host/payer sets.

The public flow supports scalar JSONPath reveal, string equality and decimal `gte` assertions. Satisfied predicates disclose no source value in `data`. Units remain provider-defined; an annotation is not a proof of currency. Unsupported regex and authenticated modes fail closed until their own integrations are qualified.

## Local checks and deployment

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm run dev             # API on 127.0.0.1:4200
npm run dev:web         # second terminal: UI on 127.0.0.1:5182/attestdns/
npm test
npm run build:vercel
npm run test:browser    # installed Chrome; ephemeral wallet and simulated providers
```

`npm run qualify:base` is an owner/operator acceptance command with a strict 0.01 USDC cap. It uses only the configured `TEST_WALLET_ADDRESS` and matching local key, records a private recovery reference and refuses an accidental fresh purchase when one already exists. Run `node scripts/qualify-base.mjs --resume` to recover that same receipt in a new process. Test keys never enter the Vercel deployment or public repository. This command spends real USDC and Primus project quota; the browser fixture uses neither.

For the hosted API, use `node scripts/qualify-base.mjs --api-origin https://attestdns.vercel.app/attestdns/api`. Add `--resume` to recover that same hosted job. Local and hosted recovery files are separate, private and ignored by Git. The hosted acceptance passed with an unchanged buyer ETH balance, zero buyer transactions and the existing Base verifier; see [the original hosted proof and settlement](evidence/hosted-base-x402.json).

`node scripts/qualify-browser.mjs --spend --funding` is a separate operator-only live Chrome check against the public product route. It requires the matching local `TEST_WALLET_ADDRESS`/`TEST_WALLET_PRIVATE_KEY`. Its Node signer permits one reviewed 0.01 USDC authorization and, with `--funding`, one exact 0.00001 ETH funding swap with a maximum 0.00002 ETH gas budget. The private key never enters the page. The harness checks the actual PULSE funding quote, confirmed swap output, original proof/signature, independent Base verifier, payment balance/nonce, reload recovery, signed private history and mobile overflow. A funding attempt is saved before broadcast and blocks accidental re-execution; a paid job has a private recovery file and must use `--resume`. These are live spending commands, separate from `npm run test:browser` and credential-free CI.

The existing credential-free CI checks installation, full SDK import, API/unit tests and both builds. Vercel uses `vercel.json`, the Node API entry `api/index.mjs`, explicit worker/assets inclusion and bounded background work. The separate public repository contains the implementation and reviewed public evidence; `.env`, private recovery files, local caches and runtime artifacts are excluded.
