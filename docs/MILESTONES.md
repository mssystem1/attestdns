# AttestDNS implementation milestones

The design and implementation were authorized on 20 December 2026. The user selected AttestDNS as the product name. This plan contains exactly 24 milestones. Each milestone records implementation evidence and the remaining acceptance checks. A fixture test, an RPC read and a funded transaction are recorded separately.

Owner direction on 21 December 2026 — prioritize a Base-only E2E demonstration for the Primus team. Broader payment networks/RPCs in milestones 19–22 are deferred until the owner requests them, with their requirements retained below. Primus supplies attestation; reuse PULSE payment providers. The owner rejected native MPC/Vercel Sandbox infrastructure. [Base demo research and design review](BASE_DEMO_REVIEW.md) separates external source checks, payment settlement and Primus task/transaction costs. No new SDK mode, runtime or gas payer has been enabled by this review.

## 1. UI and experience specification

Status — implemented specification.

Desktop and mobile screens, source URL and authenticated-template flows, disclosure review, PULSE funding, progress, receipts, wallet history, accessibility and failure recovery are specified in [UX.md](UX.md). Runtime wiring is delivered in milestones 12–15 and exercised in milestone 16.

## 2. Repository and API foundation

Status — implemented and independently checked.

Keep product source in `apps/attestdns`, alongside `apps/thesisstamp`. Maintain the separate public `mssystem1/attestdns` repository for Primus team assessment. Deliver OpenAPI, typed contracts, build, type checking, independent tests and CI. The README must explain host integration and how to run the product from either checkout.

Acceptance — build and contract tests pass in a clean standalone checkout. CI uses the committed lock file. Product history and PULSE integration boundaries are explicit.

Evidence — `npm ci --ignore-scripts`, `npm run typecheck`, `npm test` and `npm run build` pass in a separate standalone checkout. Eight tests cover the public contract and real HTTP entry points, including sanitized unexpected errors. [GitHub Actions run 1](https://github.com/mssystem1/attestdns/actions/runs/50607539690) passed for initial commit `da0b7fb`. The public repository is `https://github.com/mssystem1/attestdns`.

## 3. Safe HTTPS fetching for caller-supplied URLs

Status — complete against the owner-approved scope below. Source checks and the real guarded SDK proof are verified; paid API execution is delivered in its subsequent milestones.

Deliver the complete source policy before paid proof execution.

- Parse and bind canonical HTTPS URL, method, approved headers/body, claims and policy version before quoting. Preserve meaningful path/query bytes. Reject credentials in URL userinfo, fragments, ambiguous parsing and forbidden ports.
- Default public requests to GET. Allow upstream read-only POST through a registered source profile with a bounded body schema and an explicit retry policy.
- Resolve IPv4 and IPv6 through fixed filtering DoH, classify special-purpose ranges and reject private, loopback, link-local, metadata, multicast and invalid destinations before quoting or invoking Primus. Recheck DNS immediately before SDK execution.
- Use Primus's standard SDK for attestation with the original HTTPS hostname and independently check the signed request and proof. On 21 December 2026 the owner approved removing custom control of Primus's remote destination, relay pinning and native-MPC/Sandbox infrastructure. Those controls are removed requirements, not completed implementations; no upstream response is needed to proceed.
- Reject redirected responses in the actual SDK HTTP stream. Do not automatically retry an attestation at a redirected URL. A new destination requires a new validated request.
- Construct upstream headers from source policy. Keep incoming cookies, payment signatures and PULSE authorization out of source requests. Bind scoped connector credentials to their owner and source.
- Bound preparation and SDK execution time, streamed response bytes, JSON/parser complexity, source/verified-owner preparation concurrency and anonymous request rates. Require identity encoding instead of decompressing untrusted content. Reject unsuitable content and redirects to login/error pages. Durable execution scheduling and wallet-session wiring remain in milestones 9 and 10.
- Return stable machine-readable errors and useful browser messages. Record request ID, stage and policy decisions with secrets and sensitive URL fields excluded from diagnostics, telemetry and caches.
- Use the validating resolver's DNSSEC result and enforce registered-origin DNSSEC rules. Permit origin-wide suspension and revalidate changed DNS answers. Record source-check metadata separately from Primus-signed fields; do not promise DNS-takeover prevention.
- Exercise public/private/mixed-address, DNS-change, cancellation, timeout, size and credential-isolation cases at the application boundary; exercise redirect/framing/content limits on SDK stream chunks. Run a real standard-SDK proof with the same source policy and stream guard, then independently verify it on Base. Rejected application checks do not invoke a quote/proof handler or settle a payment.

Acceptance — application policy rejects forbidden sources before paid/proof work, cancellation releases all preparation slots, response checks reject unsupported SDK stream data, and one real source-screened, guarded proof passes local and independent Base verification with a rejected modified-data control. No custom relay or egress deployment is required. Paid API wiring remains in milestones 4, 8 and 9.

Additional implementation — `HttpResponseGuard` validates the actual Primus HTTP stream and is wired into the public qualification command. Ten guard tests and real guarded proof evidence cover status/content-type checks, redirect rejection, framing, compression rejection, byte/chunk limits, JSON limits and privacy. The earlier guarded public proof passed the existing Base verifier at block `73211379`. See [source and SDK checks](TRANSPORT.md#implemented-http-stream-guard). The owner-approved simplification removes custom remote-connection enforcement from acceptance.

Registered-source policy correction — suspension and DNSSEC requirements now apply to every request on the canonical HTTPS origin, including direct URLs, alternate profile aliases and encoded/different paths. Suspension is rechecked after DNS. Applicable rule IDs/revisions and DNSSEC requirements are bound under `attestdns-https-v2`. Regression tests first reproduced the bypasses, then verified rejection before proof/payment handling, canonical origin validation and stable rule binding.

External DNS implementation — `dohResolver.ts` is the default source resolver under `attestdns-https-v3`. It uses the fixed keyless Cloudflare filtering API, sends hostname-only A/AAAA queries, enforces bounded/checked responses and CNAME TTLs, cancels real pending requests and supplies authenticated-data status for registered DNSSEC rules. Thirteen tests cover it, including API rejection before quote/proof work. `npm run check:sources` passes through the actual default policy on three real public test names, with zero Primus/payment calls. [DNS details and live evidence](DNS.md).

Final acceptance — the clean standalone checkout passes all 104 tests, type checking, server build and the complete SDK import. Source preparation now has atomic global/source/verified-owner limits with release on every outcome, tested even with a stalled resolver. The updated qualification command performs preflight before SDK initialization, revalidates immediately before attestation, supplies only prepared headers and binds the request hash/policy revision in signed context. The [original proof](evidence/primus-source-policy.json) passed SDK verification and the existing Base verifier at block `73340083`; modified proof data caused a verifier revert. Its actual stream was HTTP 200 JSON, 1,030 wire bytes and 83 body bytes. A regression verifies that exact proof and request binding offline. Zero buyer transactions and zero payment settlements occurred. [Acceptance evidence](EVIDENCE.md#milestone-3-final-acceptance).

## 4. Headless public proof

Status — implemented and live-qualified. The reusable server service follows milestone 3's approved source checks. Paid HTTP orchestration remains in milestones 8 and 9.

Run the pinned Primus Core SDK against a controlled public HTTPS source. Check signature, exact source, recipient, selectors, conditions, context and freshness. Verify independently through an advertised Primus verifier. Record the real artifact without credentials.

Evidence — `publicProofEngine.ts`, `publicProofWorker.ts` and `primusWorkerProcess.ts` implement reviewed request/job binding, fresh source validation, bounded SDK execution, actual stream checks, awaited progress, cancellation, parent signature/policy verification and independent Base verification. Execution limits cover the whole worker/verifier lifetime. The [original service proof](evidence/primus-public-service.json) passed at Base block `73353414`, with a modified-data verifier revert, 40,242 ms execution, zero payment settlements and zero buyer transactions. `npm run qualify:public` reproduces this real service path. Twenty new tests cover real child lifecycle/IPC/progress, source/stream failures, signature/disclosure/context checks, immutable inputs, execution limits and cancellation of an actual pending RPC. The expanded local suite passes 126 tests plus type checking and build. [Server integration and workflow](PUBLIC_PROOF.md).

## 5. Selective disclosure

Status — Implemented and live-qualified for public JSONPath reveal, equality and decimal-threshold claims.

Reveal, string equality and decimal thresholds run inside the pinned Primus SDK. Real mixed claims, numeric-string predicates and JSON-number predicates passed SDK signature/policy and the existing Base verifier (blocks 73360990, 73394852 and 73395069). Predicate-only data is empty and unrelated source fields are absent. False decimals, missing fields and type mismatches produced stable live rejection codes with no attestation or payment.

Source fields must be present, scalar and type-compatible. Thresholds retain source units without local conversion; attest the provider unit/currency field when needed. Regex remains disabled because no attested regex parser is qualified for the pinned SDK. Authenticated sources are milestones 6 and 7. [Evidence](EVIDENCE.md#milestone-5-selective-disclosure).

## 6. Authenticated browser source

Status — pending.

Use registered Primus templates and backend request signing. Implement source-site sign-in, return and proof submission. Verify the original proof's disclosure policy, owner, source and request binding. Cover cancellation, expired sessions and unsupported devices.

## 7. Authenticated agent source

Status — pending.

Deliver scoped connector grants and credential references. Check owner/source/template authorization before quoting and again at execution. Test expired/revoked grants and isolation across wallets and agents.

## 8. Base x402

Status — Implemented and live-qualified with the approved funded Base test wallet; the distinct zero-ETH-balance live case is unexecuted.

Native Base USDC uses off-chain EIP-3009 authorization and facilitator-funded settlement. Explicit product fee, recipient, facilitator URL/credentials, RPC fallback and startup readiness are implemented. Quotes bind the reviewed source hash, resource, recipient, asset, network, atomic amount and expiry.

The owner-approved TEST_WALLET_ADDRESS purchase debited exactly 0.01 USDC, verified its Primus proof, settled once in Base transaction 0xfe384594dda5e803c9d64bf49a65d462d86c0a94543f4625f79889b8c72fd347 and recovered through private wallet history. No buyer transaction occurred and ETH was unchanged. The wallet held ETH, so a zero-ETH-balance live test has not been claimed. ATTESTDNS_PRICE_USDC is the human-readable fee; ATTESTDNS_PAYMENT_TIMEOUT_SECONDS remains seconds. [Runtime and evidence](BASE_WORKFLOW.md).

## 9. Durable execution and payment recovery

Status — Implemented and qualified with real durable purchase/restart recovery plus failure/concurrency fixtures.

Persist jobs, proof artifacts and payment attempts. Atomically claim each request and authorization identity. Save the verified proof before settlement. Reconcile uncertain settlement with the same authorization. Test restarts, concurrent retries and lost responses for exactly one charge.

Evidence: src/server/attestationService.ts, journalStore.ts and baseSettlement.ts save a verified proof before settlement, claim authorization identities atomically, lease jobs, reconcile exact native-USDC events and remove payment payloads at terminal states. Real purchase and fresh-process receipt/history recovery passed. API fixtures cover concurrent retries, lost responses, cancellation, source failure and ownership.

## 10. Private wallet history API

Status — Implemented and live-qualified for private wallet-signed Base history.

Wallet-signed sessions and paginated history derived from verified owner/payer identity. Cross-device access, account changes, expiry, receipt authorization and recovered jobs must retain ownership. Record payment chain separately from wallet identity.

Evidence: walletSession.ts consumes challenges atomically and creates domain-bound wallet sessions. History indexes use timestamp-plus-ID lexicographic cursors so equal timestamps cannot skip entries. Real wallet-signed recovery and ownership fixtures pass.

## 11. API integration tests

Status — Implemented: 164 API/unit tests pass; the existing credential-free CI includes API tests and both builds.

Exercise schemas, payment headers, altered quotes, incorrect payee/asset/network, expiration, malformed proof, source failure, concurrency, cancellation, CORS, history authorization and redacted errors. Run API tests in CI.

## 12. Claim builder UI

Status — Implemented and browser-fixture-qualified for the initial public Base flow. Authenticated source UI follows milestone 6.

Wire URL/template selection, claim rules, validation, quote creation and disclosure/fee review. Keep provider credentials in the registered source flow. Form state survives funding and recoverable errors.

Evidence: src/ui/main.tsx, useAttestDNS.ts and api.ts implement source/claim inputs, exact disclosure and fee review, wallet connection, payment, polling and receipts. Browser build and the public browser fixture pass.

## 13. PULSE Wallet & funding integration

Status — Base wallet and funding integrated and live-qualified; other networks remain owner-deferred.

Reuse PULSE's real connection, switching and funding drawer. Preserve one active provider. Refresh balances and quotes on account/RPC change. Use quoted-fee readiness and confirmed funding before returning to the claim. The initial qualification covers Base; the owner deferred other network presentations to milestones 19-22.

Evidence: src/pulse contains the actual PULSE wallet, network, SwapPanel and AppKit dependency closure. Product quote amount drives funding readiness. Account/network changes invalidate quotes and balances; swaps keep their explicit wallet transaction.

Live public browser acceptance confirmed the actual PULSE quote, one 0.00001 ETH Base swap and 0.014686 native USDC received at block 73495381. The same browser returned to the claim, reviewed its fee and completed a separate 0.01 USDC attestation payment. Original evidence: docs/evidence/browser-base-x402.json.

## 14. Real progress and recovery UI

Status — Implemented for actual journal stages, signature rejection, cancellation, automatic lost-response job recovery and same-job reload/resume.

Display backend stages for authorization, source access, proof verification, settlement and completion. Add elapsed time, source-login continuation, signature rejection, cancellation, long-running status and reload recovery.

Evidence: the UI reads actual backend stages, preserves the draft through funding/signature rejection and restores wallet-scoped job capabilities after reload. Cancellation is enforced before proof settlement; uncertain settlement resumes the same job.

## 15. Receipt and wallet history UI

Status — Implemented and browser-fixture-qualified for original JSON export and wallet-owned history.

Inspect original signed evidence, download JSON, filter and paginate connected-wallet history, resume the same job and deliberately start a new verification. Implement focus management, accessible statuses and responsive layouts.

Evidence: original proof inspection and JSON download, payer-owned history, source/status filtering, pagination, Open receipt and Verify again are wired. The browser fixture checks export, reload and account isolation.

## 16. Browser end-to-end tests

Status — Public Base browser fixtures and real public-route funding/purchase/recovery checks pass. Authenticated-source cases await milestone 6.

Cover public URL, authenticated template, wallet connection, low-balance funding, account/network changes, rejected prompts, source cancellation, reload, receipt export, history and duplicate recovery. Label local fixtures and real wallet acceptance independently.

Evidence: scripts/browser.e2e.mts uses installed Chrome, an ephemeral wallet and explicitly simulated proof/payment providers. The independent funded API evidence is real and is labelled separately.

The live installed-Chrome run used a local Node test-wallet signer and actual deployed APIs, Primus, CDP settlement and existing Base verifier. It covered wallet connection, live funding, reviewed payment, receipt download, reload, signed history and mobile width, with separate snapshots proving no buyer transaction/ETH debit during x402.

Additional coverage: scripts/browser.e2e.mts now starts its own built-UI preview and passes five scenarios, including zero-ETH wallet readiness, cancellation/reload, chain-change review invalidation, confirmed funding balance and recovery after the paid HTTP response is dropped. The last case reproduced the missing UI recovery before the fix, then passed with one signature/proof/settlement. The existing credential-free CI runs this browser suite after the web build. [Test details](BROWSER_E2E.md).

## 17. Agent end-to-end tests

Status — Standalone buyer implemented and live-qualified for public Base purchases and keyless recovery; authenticated-agent cases await milestone 7.

The buyer CLI handles 402, reviewed origin/recipient/asset/network, spend limits, authorization, polling, independent verification and lost-response recovery. Test the public HTTP entry points and exactly one settlement.

Evidence: scripts/qualify-base.mjs completed a real 0.01 USDC purchase, checked the original signature, confirmed zero buyer transactions/unchanged ETH and recovered the same receipt in a fresh process and wallet session. Public artifact: docs/evidence/base-x402-purchase.json.

Hosted API job att_b530568f34300b4fbebfb00551388243 and public browser job att_8de5713763ea81b1fa8e27e3c1f61a06 completed with original SDK signatures, independent Base checks, confirmed payments and wallet-owned recovery. See docs/evidence/hosted-base-x402.json and docs/evidence/browser-base-x402.json.

Standalone implementation: src/client/buyer.ts, journal.ts, verifyReceipt.ts and cli.ts provide the public buyer without server credentials. Tests cover caps and altered terms, redirects, receipt/nonce checks, signer interruption, lost responses, expired worker leases and file-journal ownership. A real isolated client spent 0.01 USDC in transaction 0xbeac35a690f937bf00962a065f248761c04becda2dae17494287aec5b806aed3; proof signature, Base verifier and native-USDC events passed. Fresh-process recovery passed with no signing key and no server credentials. [Client setup, interfaces and diagrams](AGENT_BUYER.md); [original evidence](evidence/standalone-buyer-live.json).

## 18. On-chain verification and publication

Status — Existing Base verifier qualified with real original proofs and negative controls. Optional consumer publication is not required for the current flow.

Qualify each advertised Primus verifier with the selected proof format. Reuse existing deployments where compatible. Core proof generation, receipts and private history require no new AttestDNS contract. For consumer-required public publication, use a sponsored relayer and a product-specific source/context/freshness/replay policy. Private receipts stay wallet-authorized. Claim Solana compatibility only with an identified compatible program and passing acceptance evidence. [CONTRACTS.md](CONTRACTS.md) specifies this boundary.

## 19. Arbitrum qualification

Status — Deferred by owner: initial demo is Base-only; broaden RPCs only when requested.

Native USDC funding, x402 authorization, real settlement, receipt verification and interrupted-response recovery on Arbitrum.

## 20. X Layer qualification

Status — Deferred by owner: initial demo is Base-only; broaden RPCs only when requested.

PULSE OKB-to-USDT0 funding, OKX x402 authorization, settlement and recovery on X Layer.

## 21. Robinhood qualification

Status — Deferred by owner: initial demo is Base-only; broaden RPCs only when requested.

USDG funding, configured PULSE settlement runtime, real payment and recovery on Robinhood. Check relayer gas and durable journal readiness.

## 22. Arc qualification

Status — Deferred by owner: initial demo is Base-only; broaden RPCs only when requested.

Gateway USDC funding, signature, Gateway acceptance, eventual batch evidence and recovery. Keep wallet gas USDC, wallet token USDC and Gateway spendable balance correctly represented.

## 23. TermiX qualification

Status — Documented APIs and network boundaries reviewed; live Base API access, listing and escrow delivery remain unqualified.

Match listing to the marketplace's actual supported payment chain. Integrate documented contract configuration and permitted receipt delivery for ERC-8183 work. Test evaluator access without disclosing source credentials. Record marketplace and direct x402 acceptance independently.

The documented Base backend could not be reached. Two public validating DNS resolvers returned SERVFAIL for its hostname. No provider identity was configured, and no marketplace account, listing or transaction was created. The default public x402 directory labels chain 56; Base directory support remains unverified. [API research, access evidence and remaining acceptance](TERMIX.md).

## 24. PULSE launch and complete documentation

Status — Base public launch deployed. Landing placement, slash/deep-link routing and live UI/funding/payment/recovery are checked; broader milestones retain their individual status.

Mount `/attestdns/` under the approved product name. Add description immediately below ThesisStamp's description and genuine aggregate activity below ThesisStamp's stats. Verify deep links, assets, API proxy, payment headers, privacy and existing PULSE/ThesisStamp routes. Finish README system, dataflow, browser, agent, settlement and recovery diagrams with exact setup and reproducible test evidence.

PULSE production preserves its previous source except the approved AttestDNS landing description, activity block and subpath proxy. Both /attestdns and /attestdns/ return the product. Live browser acceptance passed through the canonical public route. The API/unit suite passes 164 tests; credential-free CI also checks both builds and five browser flows. Product docs retain system, dataflow, browser, agent, settlement and recovery diagrams.

The final [public-route recheck](evidence/public-route-recheck.json) confirms HTTP 200 for both URL forms and the history deep link, API readiness, real aggregate counts, exact landing placement and mobile overflow checks. The original funded browser swap/payment evidence is retained separately.
