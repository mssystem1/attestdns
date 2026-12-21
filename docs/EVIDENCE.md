# Implementation evidence

Entries below preserve the checks and milestone status at each checkpoint. On 21 December 2026 the owner approved removing custom pinning/control of Primus's remote connection and native-MPC/Vercel Sandbox infrastructure. The current milestone 3 acceptance is application source screening, bounded standard-SDK execution and guarded, independently verified proofs; the earlier custom-transport requirement is no longer a launch dependency.

## Milestones 1 and 2

Date — 20 December 2026.

Product — AttestDNS by PULSE x402.

Source — `apps/attestdns` in the PULSE workspace, exported through the allowlisted script into the separate public product repository for Primus team assessment.

| Check | Result |
| --- | --- |
| Desktop/mobile and recovery UX | Specified in `docs/UX.md` |
| Milestone count | Exactly 24 top-level numbered milestones |
| `npm run typecheck` | Passed |
| `npm test` | Passed, 8 foundation tests |
| `npm run build` | Passed |
| HTTP health/catalog/OpenAPI | Covered through a live local HTTP listener |
| Request/claim errors | Covered before engine invocation |
| Sensitive malformed JSON body | Excluded from HTTP error response |
| Initial catalog | Exposes zero live payment rails and unavailable dynamic proof execution |
| CI on separate repository | [Run 1 passed](https://github.com/mssystem1/attestdns/actions/runs/50607539690), commit da0b7fb |
| Standalone dependency/build qualification | Fresh install from committed lock, type check, tests and server build passed |
| Live Primus proof/payment | Scheduled in their numbered qualification milestones |

Node.js — 22.18.0. Dependencies are pinned in `package.json` and `package-lock.json`. Initial installation used `npm install --workspaces=false --ignore-scripts`. A separate checkout uses `npm ci --ignore-scripts`. Both select WASM qualification instead of running the native addon installer.

## Milestone 3 request-policy implementation

`npm run typecheck`, `npm test` and `npm run build` pass after the request gate and scoped configuration changes. There are 24 tests in the current suite. Source cases cover canonical bytes, ambiguity, IPv4/IPv6 special-use, mixed DNS answers, request binding, read-only POST profiles, suspended sources, DNSSEC requirements, repeat resolution, cancellation, deadlines, stable errors, bounded rate limits and incoming credential isolation. HTTP tests verify that rejected destinations never reach the quote/proof handler or receive a payment challenge.

`npm run check:env` confirms that `PRIMUS_APP_ID_ATTESTDNS` and `PRIMUS_APP_SECRET_ATTESTDNS` are present with valid formats in the local workspace configuration. Neither value is printed or exported. Existing PULSE Primus keys are not read by AttestDNS.

At this checkpoint, actual SDK response limits and worker acceptance were still unqualified; later sections record their implementation. Custom remote destination pinning was subsequently removed from scope with the owner's approval. [TRANSPORT.md](TRANSPORT.md) records the current responsibility boundary.

## Verifier configuration and RPC evidence

Verifier/RPC validation and RPC fixture tests bring the suite to 30 passing tests. Type checking and the server build pass. The RPC fixtures verify wrong-chain rejection before code lookup, checked fallback behavior, empty-code rejection and sanitized contract-call errors without wallet signing or transaction methods. Fixture responses do not establish signature validity.

`npm run check:verifiers` succeeded against the configured Base RPC. Chain ID matched `8453`, and deployed bytecode was present at the official Primus enterprise address `0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE`. This check submitted no proof or transaction. The live public SDK proof command is a separate qualification step.

## Real public Primus artifacts

The reveal and predicate artifacts under `docs/evidence/` were issued by Primus through Core SDK 0.3.9 using the local AttestDNS project credentials. Their source is the fixed public JSONPlaceholder record, and their recipient is a public test address. Original signed fields are preserved. The files were checked against the actual app ID and app secret before export; neither credential appears in them. No personal source account or private response was used.

| Live check | Evidence |
| --- | --- |
| Reveal signature and exact selected values | SDK verification passed; `title` and `taskId` only |
| Existing Base verifier | Reveal rechecked at block `73007575`; predicate at block `73007586` |
| Modified-data negative controls | Real contract reverts, distinguished from RPC/network failures |
| Equality and `>=` assertion privacy | Signed conditions; `data` is `{}` |
| False assertions | SDK code `00104`; no attestation issued; zero payment settlements |
| Base wallet transaction | None; verifier calls use `eth_call` |
| Response MIME regression | Raw text/plain fixture rejected before receipt export |

Offline regression tests verify the real signatures and source, context, lifetime, selector, condition and disclosure policy. These results do not qualify all private sources or x402 settlement.

The expanded local suite passes 37 tests, plus type checking and server build. Independent CI signature tests exposed the published SDK's missing runtime `tslib` declaration, which had been supplied by an ancestor PULSE dependency on Windows. AttestDNS now declares `tslib` directly, and CI imports the complete SDK before testing to catch standalone dependency failures.

## Scope correction

The unapproved manual GitHub Actions credential-qualification workflow and native-runtime experiment were removed. Neither Primus credential was uploaded to GitHub, and the manual workflow was not dispatched. Standard credential-free build and test CI remains. Production credentials belong in Vercel server-side environment variables under the agreed PULSE deployment pattern.

## Actual response-stream enforcement

The standalone suite passes 48 tests, including ten dedicated HTTP guard tests and an additional real-artifact regression. Type checking and the server build pass. The guard operates on the SDK's actual `stream-data` bytes and is now wired into `npm run qualify:primus`; it does not rely on an earlier fetch of the endpoint.

The fixed public source produced the [guarded original proof](evidence/primus-http-response.json), accepted by the existing Base verifier at block `73211379`. It returned HTTP 200 with JSON content type, 1,107 wire bytes and 83 body bytes. The callback split the header and body across two chunks. Only the selected title is present in the signed data. Source headers and unrelated source fields were not exported, and the actual Primus credential values were checked to be absent from the evidence file.

HTTP status, content type and byte counts in this evidence are observations by the guard, separate from the original Primus-signed fields. This does not qualify private sources, native MPC or actual connection IP pinning. The owner rejected the native MPC/Vercel Sandbox proposal; it must not be implemented as a pending-approved path.

The updated, reproducible `npm run qualify:primus` command also passed with the guard enabled: SDK signature and exact selected fields were valid, Base accepted the proof at block `73212443`, and changed proof data caused a contract revert. That run observed HTTP 200, 1,119 wire bytes and 83 body bytes. Its original operator artifact is retained in ignored `.pulse/qualification/`. No wallet transaction or payment settlement occurred.

## Registered-source scope enforcement

Three regression cases first reproduced a bypass of suspension/DNSSEC requirements through direct URLs or aliases, and suspension becoming active during DNS resolution. The source gate now applies registered source-security rules to the canonical HTTPS origin, covering encoded/different paths, and rechecks suspension after DNS. Rule revisions and DNSSEC requirements are included in request binding under `attestdns-https-v2`, with a deterministic order independent of registry insertion order.

Six added tests cover the reproduced cases, canonical origin validation, immutable policy binding and the real HTTP entry point. A suspended direct URL receives a structured 503 with `paymentState: not_requested`, no payment challenge, no DNS work and no call to the proof/payment handler. These are application request-policy tests; the later source-screened SDK check covers the combined standard proof flow.

The final standalone run passes all 54 tests, type checking and the server build.

## External DNS source screening

The current local suite passes 82 tests, type checking and the server build. Thirteen added tests cover the new default Cloudflare filtering DoH resolver through local HTTP fixtures, source policy and the HTTP API: hostname privacy, both address families, DNSSEC requirements, domain blocks, private/mixed responses, negative answers, CNAME/TTL handling, bounds, redirect rejection and cancellation of actual pending requests.

The live `npm run check:sources` also passed through the default `SourcePolicy`: `cloudflare.com` returned authenticated public IPv4/IPv6 answers; the documented benign malware test was blocked; the deliberately invalid DNSSEC domain failed resolution. [Recorded result](evidence/source-dns-screening.json). No SDK proof, buyer payment or transaction was submitted. These are source-screening results, not remote connection-pinning evidence. [Current design review](BASE_DEMO_REVIEW.md) records Base-only demo priority and deferred additional chains.

## Milestone 3 final acceptance

Date — 21 December 2026. Status — complete under the owner's approved simplification. Custom relay destination pinning, native MPC and Sandbox infrastructure are removed requirements. The product proceeds with application source screening and standard Primus attestation.

| Acceptance check | Result |
| --- | --- |
| URL/IP/credential policy | Private, mixed and special-use destinations, ambiguous URLs and prohibited headers rejected before quote/proof handling |
| External DNS | Live signed public source accepted, benign malware test blocked and broken-DNSSEC test rejected through the default policy |
| Source and verified-owner preparation budgets | Defaults 16 global / 2 per origin / 1 per verified owner; atomic acquisition, no trust in a body recipient, slots freed on failure/cancel/deadline |
| Actual response stream | Redirect/status/MIME, framing, compression, bytes, chunks and JSON complexity checked by `HttpResponseGuard` |
| Bounded standard SDK execution | 90-second SDK timeout; 125-second parent deadline; worker terminated on response-policy failure |
| Combined live source policy and proof | [Original public proof](evidence/primus-source-policy.json), WASM/ProxyTLS, SDK signature valid |
| Independent Base verification | Existing enterprise verifier accepted at block `73340083`; modified data caused a verifier revert |
| Request and disclosure binding | Exact source/method, recipient, selectors/conditions, nonce, policy version and prepared request hash; only title/task ID disclosed |
| Actual checked HTTP response | 200, `application/json`, 1,030 wire bytes, 83 body bytes |
| Clean standalone checks | 104 tests passed; type checking, server build and complete SDK import passed |
| Credential handling | Actual Primus/CDP credentials and test-wallet private key absent from all 62 public export files |
| Buyer funds | Zero payment settlements and zero buyer transactions in milestone 3 qualification |

The pinned SDK returns an empty `request.header` field even when the service supplies JSON/identity headers. The qualification initially rejected that format; the corrected check preserves the original empty signed field and separately checks the prepared request hash in signed context. It never fills in or edits signed fields. The new regression recomputes that request binding and verifies the saved real proof offline. DNS results and response metadata are explicitly service observations.

The updated dependency lock was installed cleanly in both the app and the standalone checkout. Native addon scripts remain disabled and the Core SDK remains pinned to 0.3.9. The runtime-only dependency audit (`--omit=dev`) reports zero high/critical findings, 15 low and two moderate; this is not a claim about development dependencies or completion of milestone 11.

Paid HTTP execution, durable job/payment recovery, authenticated-source coverage and browser/agent E2E acceptance retain their numbered milestones. Milestone 3 no longer waits for an upstream connection-pinning API.

## USDC fee configuration

At the owner's request, `ATTESTDNS_PRICE_USDC` replaces the atomic-unit environment setting. The configured `0.01` converts exactly to `10000` for x402. Inputs with more than six decimal places, scientific notation, non-positive prices or values beyond the configured amount bound are rejected without rounding. A legacy atomic-only configuration cannot become an unintended whole-USDC fee. `ATTESTDNS_PAYMENT_TIMEOUT_SECONDS=300` remains in seconds, as requested; it is a five-minute payment expiry.

The expanded suite passes 106 tests, including smallest-unit, trailing-zero, large exact amount and legacy-setting cases, plus type checking and server build. The workspace `.env` was migrated preserving the 0.01-USDC fee and every unrelated value. No payment or wallet transaction was submitted for this change.

## Milestone 4 reusable public service

The reusable engine, child worker and bounded process protocol are implemented. The [reviewed original proof](evidence/primus-public-service.json) was produced by this service, not injected by a test adapter. It passed the parent's independent SDK signature/policy checks and the existing Base verifier at block `73353414`. Modified data caused an actual verifier revert. Execution took 40,242 ms; the checked source response was HTTP 200 JSON, 1,024 wire bytes and 83 body bytes. The run made no buyer payment or wallet transaction. The command is `npm run qualify:public`.

Twenty additional tests bring the app suite to 126 passes, with type checking and server build passing. Controlled SDK fixtures check source changes, request hashes, privacy, status/framing enforcement, malformed artifacts, vendor-error redaction and bounded cleanup. Actual Node child processes verify termination on success/cancel/deadline, environment isolation, malformed/oversized/flooding IPC, abrupt exit/channel loss and awaited asynchronous progress. Parent tests verify the saved real signature, changed quote/job/recipient/source policy, unrelated disclosures, expiry, independent-verifier results, immutable inputs and source/owner/global execution limits. A real local HTTP RPC test confirms cancellation closes the pending request without advancing to fallback. Those fixtures do not substitute for the separate live proof above.

The default public HTTP API stays unavailable for paid execution until its payment/job coordinator is integrated. This checkpoint completes the reusable headless public reveal service; remaining disclosure operators and authenticated templates retain milestones 5–7. [Exact integration boundary and sequence diagram](PUBLIC_PROOF.md).

## Milestone 5 selective disclosure

Original SDK artifacts: [mixed claims](evidence/disclosure-mixed.json), [numeric-string predicates](evidence/disclosure-decimal-string.json), [JSON-number reveal and predicate](evidence/disclosure-decimal-number.json). Existing Base verifier acceptance: blocks 73360990, 73394852 and 73395069. The predicate-only artifact has empty data and omits unrelated fixture fields.

Real rejection records: [false decimal](evidence/disclosure-false-decimal.json), [missing field](evidence/disclosure-missing.json), [type mismatch](evidence/disclosure-type-mismatch.json). These contain no attestation and no settlement. No wallet transaction was sent in these tests. Independent tests recheck the original positive signatures, exact requested selectors/conditions/context and disclosure. All published evidence was scanned against configured secret values.

## Real Base x402 purchase

[Original sanitized receipt and payment evidence](evidence/base-x402-purchase.json). Exactly 10,000 atomic native USDC (0.01 USDC) was debited. Primus signed the requested READY condition without disclosing its value in data; the existing Base verifier accepted the proof. CDP settled the authorization in transaction 0xfe384594dda5e803c9d64bf49a65d462d86c0a94543f4625f79889b8c72fd347, Base block 73414332. The coordinator independently matched AuthorizationUsed and Transfer logs. The buyer sent zero transactions and its ETH balance was unchanged. A fresh process reopened the persisted receipt through a single-use wallet history challenge. No second proof or charge occurred. Raw balances, payment payloads, recovery tokens and credentials were omitted from this public artifact.
