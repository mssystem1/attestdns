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

Status — in progress. Request-policy implementation and tests are separate from live Primus connection qualification.

Deliver the complete source policy before paid proof execution.

- Parse and bind canonical HTTPS URL, method, approved headers/body, claims and policy version before quoting. Preserve meaningful path/query bytes. Reject credentials in URL userinfo, fragments, ambiguous parsing and forbidden ports.
- Default public requests to GET. Allow upstream read-only POST through a registered source profile with a bounded body schema and an explicit retry policy.
- Resolve IPv4 and IPv6, classify special-purpose ranges and reject private, loopback, link-local, metadata, multicast and invalid destinations. Enforce the approved destination on the actual connection used by Primus, including retries and DNS changes.
- Isolate worker egress from PULSE internal services. Preserve end-to-end TLS and the upstream hostname for SNI, certificate validation and the signed source. Select a Primus transport with enforceable connection policy. A preliminary fetch is insufficient acceptance evidence.
- Reject automatic redirects by default. A registered redirect needs an explicitly approved destination, fresh validation and origin-specific credential policy.
- Construct upstream headers from source policy. Keep incoming cookies, payment signatures and PULSE authorization out of source requests. Bind scoped connector credentials to their owner and source.
- Bound connection time, response time, streamed response bytes, decompression, JSON/parser complexity, per-wallet/per-source concurrency and request rates. Reject unsuitable content and redirects to login/error pages.
- Return stable machine-readable errors and useful browser messages. Record request ID, stage and policy decisions with secrets and sensitive URL fields excluded from diagnostics, telemetry and caches.
- Use DNSSEC validation where supported. Permit registered-source suspension and record DNS/certificate changes for investigation. A routine public IP rotation is revalidated. Domain takeover remains a source-trust risk.
- Exercise controlled public/private/mixed-address, DNS-change, redirect, TLS, timeout, size and credential-isolation fixtures through the production connection path. Rejections occur before payment settlement.

Acceptance — an approved public request succeeds on the attestation transport, every prohibited destination fails there, cancellation releases resources, and a rejected source has zero payment settlements. Record any Primus transport capability requiring upstream confirmation as a concrete live-qualification blocker.

Additional implementation — `HttpResponseGuard` validates the actual Primus HTTP stream and is wired into the public qualification command. Ten guard tests and real guarded proof evidence cover status/content-type checks, redirect rejection, framing, compression rejection, byte/chunk limits, JSON limits and privacy. The guarded public proof passed the existing Base verifier at block `73211379`. See [transport evidence](TRANSPORT.md#implemented-http-stream-guard). This does not mark source IP pinning or worker egress complete. The owner rejected the native MPC/Vercel Sandbox proposal. External DNS/source screening has now been researched and live-tested; the stronger original remote-connection requirement remains a separate scope decision, not a claimed result of DNS preflight.

Registered-source policy correction — suspension and DNSSEC requirements now apply to every request on the canonical HTTPS origin, including direct URLs, alternate profile aliases and encoded/different paths. Suspension is rechecked after DNS. Applicable rule IDs/revisions and DNSSEC requirements are bound under `attestdns-https-v2`. Regression tests first reproduced the bypasses, then verified rejection before proof/payment handling, canonical origin validation and stable rule binding.

External DNS implementation — `dohResolver.ts` is now the default source resolver under `attestdns-https-v3`. It uses the fixed keyless Cloudflare filtering API, sends hostname-only A/AAAA queries, enforces bounded/checked responses and CNAME TTLs, cancels real pending requests and supplies authenticated-data status for registered DNSSEC rules. Thirteen new tests pass, including API rejection before quote/proof work. `npm run check:sources` also passes through the actual default policy on three real public test names, with zero Primus/payment calls. [DNS details and live evidence](DNS.md). This completes the external-screening component, not the original remote-connection enforcement requirement.

## 4. Headless public proof

Status — public SDK and Base verifier qualification implemented; API worker integration remains pending milestone 3's transport acceptance.

Run the pinned Primus Core SDK against a controlled public HTTPS source. Check signature, exact source, recipient, selectors, conditions, context and freshness. Verify independently through an advertised Primus verifier. Record the real artifact without credentials.

Evidence — real public [reveal](evidence/primus-public-reveal.json) and [predicate](evidence/primus-public-predicates.json) artifacts passed local SDK verification and Base `eth_call`. Modified data caused a verifier revert. The operator CLI uses a fixed public JSON test record and no wallet transaction. `proofPolicy.ts` checks source/recipient, exact selectors, signed conditions, context, lifetime and export disclosure. These checks are reused by offline tests against the real artifacts. This status does not complete dynamic-source transport or paid API acceptance.

## 5. Selective disclosure

Status — reveal/equality/integer-threshold formats qualified on a public fixture. Full operator and source coverage remains in progress.

Deliver reveal, string equality and decimal threshold operators. Keep conditions within Primus attestation execution. Test absent fields, type mismatches, false predicates and numeric units. Enable regex only after attested-parser qualification for the pinned SDK.

Observed SDK behavior — reveals use `data`; satisfied predicates use signed `attConditions` and disclose no values through `data`. A controlled false equality/threshold test returned `00104` without an attestation. Treat predicates as assertions. Do not manufacture per-field booleans from absent data. Remaining qualification includes decimals and numeric limits, missing/type-mismatched fields, units, mixed operators, supported private-source artifacts and any proposed regex support.

## 6. Authenticated browser source

Status — pending.

Use registered Primus templates and backend request signing. Implement source-site sign-in, return and proof submission. Verify the original proof's disclosure policy, owner, source and request binding. Cover cancellation, expired sessions and unsupported devices.

## 7. Authenticated agent source

Status — pending.

Deliver scoped connector grants and credential references. Check owner/source/template authorization before quoting and again at execution. Test expired/revoked grants and isolation across wallets and agents.

## 8. Base x402

Status — configuration and read-only provider checks implemented; quote/payment execution and funded acceptance remain pending. This foundation does not mark milestone 8 complete or bypass milestone 3.

Native USDC, off-chain EIP-712 authorization and facilitator-funded settlement. Implement product fee/recipient/rail settings, CDP credentials, permitted facilitator URL, Base RPC/fallback and startup readiness validation. Probe the configured chain and facilitator support before advertising a payment option. Bind quote resource, recipient, asset, network and atomic amount. A funded acceptance wallet with zero Base ETH must complete one purchase without a buyer `eth_sendTransaction` call. [CONFIGURATION.md](CONFIGURATION.md) maps the existing PULSE environment names to their implementation milestones.

Evidence — `paymentConfig.ts` validates explicit product settings and confines CDP credentials to its production endpoint. `paymentReadiness.ts` reuses the unchanged PULSE CDP JWT helper and performs bounded, cancellable read-only provider checks. Six configuration tests and nine local HTTP tests cover exact prices, separate product settings, key formats, wrong chains/assets, RPC fallback, v1/other-network facilitator responses, missing signers, authentication errors, redirect credential isolation, response limits, timeout and cancellation. The real `npm run check:payments` passed for Base native USDC and authenticated CDP v2 `exact` support, with product payment configuration disabled and zero buyer payments. No `/verify`, `/settle` or buyer transaction was submitted. Durable settlement and the funded zero-ETH E2E purchase are still required.

## 9. Durable execution and payment recovery

Status — pending.

Persist jobs, proof artifacts and payment attempts. Atomically claim each request and authorization identity. Save the verified proof before settlement. Reconcile uncertain settlement with the same authorization. Test restarts, concurrent retries and lost responses for exactly one charge.

## 10. Private wallet history API

Status — pending.

Wallet-signed sessions and paginated history derived from verified owner/payer identity. Cross-device access, account changes, expiry, receipt authorization and recovered jobs must retain ownership. Record payment chain separately from wallet identity.

## 11. API integration tests

Status — pending.

Exercise schemas, payment headers, altered quotes, incorrect payee/asset/network, expiration, malformed proof, source failure, concurrency, cancellation, CORS, history authorization and redacted errors. Run API tests in CI.

## 12. Claim builder UI

Status — pending.

Wire URL/template selection, claim rules, validation, quote creation and disclosure/fee review. Keep provider credentials in the registered source flow. Form state survives funding and recoverable errors.

## 13. PULSE Wallet & funding integration

Status — pending.

Reuse PULSE's real connection, switching and funding drawer. Preserve one active provider. Refresh balances and quotes on account/RPC change. Use quoted-fee readiness and confirmed funding before returning to the claim. Exercise all five network funding presentations.

## 14. Real progress and recovery UI

Status — pending.

Display backend stages for authorization, source access, proof verification, settlement and completion. Add elapsed time, source-login continuation, signature rejection, cancellation, long-running status and reload recovery.

## 15. Receipt and wallet history UI

Status — pending.

Inspect original signed evidence, download JSON, filter and paginate connected-wallet history, resume the same job and deliberately start a new verification. Implement focus management, accessible statuses and responsive layouts.

## 16. Browser end-to-end tests

Status — pending.

Cover public URL, authenticated template, wallet connection, low-balance funding, account/network changes, rejected prompts, source cancellation, reload, receipt export, history and duplicate recovery. Label local fixtures and real wallet acceptance independently.

## 17. Agent end-to-end tests

Status — pending.

The buyer CLI handles 402, reviewed origin/recipient/asset/network, spend limits, authorization, polling, independent verification and lost-response recovery. Test the public HTTP entry points and exactly one settlement.

## 18. On-chain verification and publication

Status — pending.

Qualify each advertised Primus verifier with the selected proof format. Reuse existing deployments where compatible. Core proof generation, receipts and private history require no new AttestDNS contract. For consumer-required public publication, use a sponsored relayer and a product-specific source/context/freshness/replay policy. Private receipts stay wallet-authorized. Claim Solana compatibility only with an identified compatible program and passing acceptance evidence. [CONTRACTS.md](CONTRACTS.md) specifies this boundary.

## 19. Arbitrum qualification

Status — pending.

Native USDC funding, x402 authorization, real settlement, receipt verification and interrupted-response recovery on Arbitrum.

## 20. X Layer qualification

Status — pending.

PULSE OKB-to-USDT0 funding, OKX x402 authorization, settlement and recovery on X Layer.

## 21. Robinhood qualification

Status — pending.

USDG funding, configured PULSE settlement runtime, real payment and recovery on Robinhood. Check relayer gas and durable journal readiness.

## 22. Arc qualification

Status — pending.

Gateway USDC funding, signature, Gateway acceptance, eventual batch evidence and recovery. Keep wallet gas USDC, wallet token USDC and Gateway spendable balance correctly represented.

## 23. TermiX qualification

Status — pending.

Match listing to the marketplace's actual supported payment chain. Integrate documented contract configuration and permitted receipt delivery for ERC-8183 work. Test evaluator access without disclosing source credentials. Record marketplace and direct x402 acceptance independently.

## 24. PULSE launch and complete documentation

Status — pending.

Mount `/attestdns/` under the approved product name. Add description immediately below ThesisStamp's description and genuine aggregate activity below ThesisStamp's stats. Verify deep links, assets, API proxy, payment headers, privacy and existing PULSE/ThesisStamp routes. Finish README system, dataflow, browser, agent, settlement and recovery diagrams with exact setup and reproducible test evidence.
