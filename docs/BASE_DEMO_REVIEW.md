# Base-only E2E demo: research and design review

Research date: 21 December 2026. This document records the owner's updated Base-first direction and approved milestone 3 scope correction. It does not enable a payment rail, change the SDK/runtime, create a contract or submit a funded transaction.

## Owner direction

- Deliver the E2E demonstration on Base first. Additional payment networks/RPCs follow only when requested after Primus team assessment.
- Use Primus for attestation. Reuse PULSE's x402 providers. Use ordinary application validation and external services for source checks.
- Reject the native-MPC/Vercel Sandbox proposal. Keep the agreed Vercel product deployment and `/attestdns/` route.
- Remove the extra requirement to control or pin Primus's remote connection. Complete milestone 3 with application-owned source checks and standard Primus attestation, without waiting for the Primus team.
- Preserve the UI, funding drawer, claim builder, verified receipts, wallet-owned history, durable payment recovery and browser/agent E2E requirements. Base-only does not mark the deferred networks implemented.

## Separate the three costs

| Operation | Documented behavior | Demo responsibility |
| --- | --- | --- |
| x402 purchase | The facilitator verifies and settles the buyer's accepted payment. | Existing PULSE CDP Base/native-USDC rail; off-chain buyer authorization. |
| Enterprise Core proof | `@primuslabs/zktls-core-sdk` uses project credentials. Proof generation and later blockchain use are separate steps. | This is the package currently installed. Its real proof and Base verifier read have already been qualified; this is not an on-chain Network task. |
| Primus Network task | `@primuslabs/network-core-sdk` initializes with a server wallet, submits an on-chain task, performs attestation, then polls the task result. | For an actual Network task demo, use a dedicated funded Base service signer, with fee/gas limits and durable transaction recovery. This integration is proposed, not live-qualified. |

The Network SDK source calculates the current task charge using `queryLatestFeeInfo(tokenSymbol)`: `(attestorFee + primusFee) * attestorCount`. Its ETH path supplies that charge as transaction `value`; transaction gas is additional. A paymaster sponsoring gas does not by itself provide this task-fee value. A pre-funded service wallet is the simplest initial payer and avoids adding a new sponsorship contract/provider for the demonstration. The service's Base ETH inventory and the USDC received through x402 are separate balances; no automatic per-request conversion or bridge is implied.

For the on-chain path, the documented calls are `init(wallet, 8453)`, `submitTask({ address })`, `attest(params)` and `verifyAndPollTaskResult({ taskId, reportTxHash })`. SDK/contract qualification must preserve the intended proof recipient and verified payment owner independently of the service transaction sender. Never derive private-history ownership from the body recipient alone.

There is no need to require the buyer to submit the Primus task transaction. The proposed service payer submits it. Actual zero-buyer-ETH acceptance still needs a funded E2E test; the current read-only checks are not that test.

Sources: [Enterprise backend workflow](https://docs.primuslabs.xyz/enterprise/core-sdk/overview/), [Network backend example](https://docs.primuslabs.xyz/build/for-backend/simpleexample/), [Network SDK fee/transaction implementation at inspected revision](https://github.com/primus-labs/network-core-sdk/blob/ec157e816d108a6fabdd42cb3a83375618c217e0/src/classes/TaskContract.ts), [CDP facilitator](https://docs.cdp.coinbase.com/x402/seller/facilitator), [Alchemy sponsorship alternative](https://www.alchemy.com/docs/wallets/transactions/sponsor-gas).

## Simple milestone 3 source checks

The existing `src/server/sourcePolicy.ts` performs URL/request preparation without importing Primus. Its original default was Node DNS, which did not expose authenticated DNSSEC status. The implemented default now uses Cloudflare's filtering DoH API through `dohResolver.ts`. Primus is invoked separately for attestation.

Implemented external provider: Cloudflare's keyless malware/phishing-filtering DoH endpoint, `https://security.cloudflare-dns.com/dns-query`, with JSON requests and A/AAAA lookups. Only the hostname is sent, not a complete sensitive source URL, cookie or API token. URL canonicalization, special-use IP rejection, scoped credentials, source suspension, deadlines and immutable request binding remain in AttestDNS. There is no unfiltered resolver fallback after rejection. An unsigned zone is distinct from a failed DNSSEC requirement. [Implementation and tests](DNS.md) record the full boundary.

Live read-only observations on the documented endpoint:

| Query | Result |
| --- | --- |
| `cloudflare.com`, A and AAAA | HTTP 200, DNS status 0, `AD=true`, public IPv4/IPv6 answers |
| Cloudflare's benign `malware.testcategory.com` test, A | HTTP 200, blocked answer `0.0.0.0` |
| `dnssec-failed.org`, A | HTTP 200, DNS status 2 / SERVFAIL, no addresses, `AD=false` |

The original API probe used fixed public test names, without keys, file writes or source-page requests. The reproducible `npm run check:sources` now passes through the actual default source policy. [Recorded result](evidence/source-dns-screening.json). This runtime wiring has not been deployed and does not qualify Primus remote destination pinning.

Google Public DNS provides an alternative JSON DoH API with DNSSEC information. For optional URL threat intelligence, Google Web Risk is the commercial product; Google's Safe Browsing API is restricted to non-commercial use. Web Risk Lookup receives the queried URL, so private URLs must not be sent without a deliberate privacy policy. Additional reputation APIs are not necessary for the initial keyless DNS screening path.

Sources: [Cloudflare filtering and test domain](https://developers.cloudflare.com/1.1.1.1/setup/), [JSON DoH API](https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/dns-json/), [Google DNS alternative](https://developers.google.com/speed/public-dns/docs/doh/json), [Web Risk Lookup](https://docs.cloud.google.com/web-risk/docs/lookup-api), [Safe Browsing commercial-use boundary](https://developers.google.com/safe-browsing/reference).

## Approved boundary correction

External DNS/reputation checks screen a requested source. They do not pin or configure Primus's remotely controlled source connection. After discussing that boundary, the owner approved removing the extra remote-connection requirement and explicitly directed completion of milestone 3. Application source checks, credential isolation, execution/response limits and standard Primus proof validation remain. The milestone no longer depends on a supported pinning interface, Sandbox deployment or an upstream response. This records an approved scope change, not a claim that DNS screening enforces a relay destination. [OWASP distinguishes DNS validation from connection-time enforcement](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

## Proposed demo flow

```mermaid
sequenceDiagram
    participant Buyer as Browser or agent
    participant API as AttestDNS on Vercel
    participant DNS as External DNS screening
    participant CDP as PULSE CDP facilitator
    participant Primus as Primus SDK / existing contracts
    Buyer->>API: URL/template and claims
    API->>DNS: Hostname-only source checks
    API-->>Buyer: Bound Base-USDC x402 quote
    Buyer->>API: Same request and typed payment authorization
    API->>CDP: Verify authorization
    Note over API,Primus: Network task path: service Base wallet funds task fee and gas
    API->>Primus: Perform the requested attestation
    Primus-->>API: Original proof and applicable task/transaction evidence
    API->>API: Independently verify and durably save proof
    API->>CDP: Settle once, reconcile an uncertain response
    API-->>Buyer: Receipt and private wallet history
```

Before claiming E2E completion, exercise the actual browser and agent purchase with zero buyer ETH, verify the intended claim/recipient, confirm exactly one charge, recover a lost response and reopen the receipt through wallet-authorized history. If a Network task is used, also verify the real task fee, gas payer and task outcome. The service fronts any necessary task costs until x402 settlement; budget and retry controls must account for failed proof/settlement attempts.
