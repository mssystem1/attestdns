# HTTPS source checks and standard Primus attestation

## Implemented request gate

`src/server/sourcePolicy.ts` runs before the `/verify` handler can produce an x402 quote or invoke a proof engine. It binds the canonical HTTPS source, method, headers, body, requested claims, recipient, verifier network, template/profile revision, credential reference and policy version into a SHA-256 request identifier. Source query ordering and encoded path/query values are preserved. A new DNS answer is required on each preparation.

Public requests use GET and service-generated JSON/identity headers. Registered read-only profiles can resolve approved inputs into a bounded POST request on their configured origin and path. User-supplied cookies, PULSE sessions and payment headers cannot become upstream headers. Credential insertion is reserved for owner-authorized source grants.

The gate rejects non-HTTPS URLs, alternate ports, userinfo, fragments, dot segments, control bytes, ambiguous IPv4 syntax, reserved names, special-use IPv4/IPv6 and mixed public/private DNS answers. IPv6 is restricted to global unicast with special-purpose and documentation blocks excluded. This deliberately conservative policy may reject special-purpose services that are globally reachable.

Preparation defaults to a four-second deadline, 16 active preparations globally, two per canonical source origin and one per verified owner when supplied by trusted server code. `prepare(request: VerifyRequest, signal?: AbortSignal, context?: SourcePreparationContext): Promise<PreparedSource>` accepts that verified identity separately from the public request. A body recipient is never an authenticated identity. All acquired slots release on success, failure, deadline or cancellation, even if an injected resolver ignores abort; maps contain only active scopes. The HTTP gate also rate limits by socket identity and bounds its identity map. Incoming `X-Forwarded-For` is not trusted. Stable source errors include the request identifier and do not echo URLs, credentials or resolver exceptions. Durable job scheduling and wallet-session integration remain in milestones 9 and 10.

The default now uses the fixed, keyless Cloudflare filtering DoH API. It queries A/AAAA with checking enabled, validates both responses, bounds JSON/records/CNAME chains and propagates cancellation. The validating resolver's authenticated-data flags determine `secure` versus `insecure`; required DNSSEC rules remain enforced by source origin. A caller cannot set this result or choose a resolver in the HTTP body. `npm run check:sources` passes the actual default source policy against signed, blocked and failed-resolution public fixtures. [DNS implementation and evidence](DNS.md).

Source suspension and DNSSEC requirements follow the canonical HTTPS origin. They apply across templates, direct URLs, profile aliases and alternate or percent-encoded paths on that origin. Profile origin configuration is normalized and validated at construction. Suspension is checked both before and after asynchronous DNS work. Other origins are unaffected. Policy version `attestdns-https-v2` introduced sorted applicable source-rule IDs, revisions and DNSSEC requirements in the immutable request hash. Revision `attestdns-https-v3` retains those bindings and identifies the filtering DoH default.

## Owner-approved responsibility boundary

On 21 December 2026, after reviewing the SDK limitation, the owner approved removing custom control/pinning of Primus's remote source connection and rejected native-MPC/Vercel Sandbox infrastructure. Milestone 3 now requires application-owned URL/IP/DNS checks, credential isolation, bounded execution, actual response-stream validation and independently checked standard Primus proofs. It does not depend on a reply to the upstream interface question.

1. AttestDNS validates and binds the source before quoting or initializing proof work, then revalidates immediately before SDK execution. It never supplies rejected URLs or forwarded browser/payment credentials to Primus.
2. Primus performs attestation using its standard WASM/ProxyTLS path and original HTTPS hostname. The product does not replace its TLS transport, relay or certificate machinery.
3. The actual SDK response stream must pass status, redirect, framing, encoding, byte and JSON limits. Redirects fail the job; the product does not submit another request to a redirect target.
4. SDK execution has a 90-second timeout and a 125-second parent deadline. Response-policy failure exits the worker; the parent terminates it on failure/deadline. Cancellation and durable job ownership must be wired through the reusable API worker in milestones 4 and 9.
5. The original signed proof must match the exact source/method, qualified signed-metadata representation, selectors, conditions, recipient, freshness, nonce and source-policy request hash. The pinned SDK returns an empty signed header field even when the service supplies public JSON/identity headers; keep it empty and reject unexpected disclosed headers. The request hash binds the service's prepared inputs in signed context; DNS/header-policy decisions remain service observations. SDK verification and an independent existing Base verifier call must succeed; changed proof data must be rejected.
6. DNS observations and stream metadata are labeled as service observations, separate from Primus-signed fields. Domain takeover is not universally prevented by this product.

## SDK findings

Inspected package — `@primuslabs/zktls-core-sdk` version `0.3.9`, pinned in the lock file.

The package's `dist/assembly_params.js` preserves the requested hostname and passes `proxyUrl` to the algorithm. Its `noProxy` switch clears that proxy only in MPC mode. The default ProxyTLS mode uses the attestor relay, so setting `noProxy` in a request does not establish destination pinning there.

`startAttestation` accepts algorithm/relay URL overrides and execution options. The published options have no destination-address pin or DNS connector. AttestDNS keeps the standard relay, applies its own source gate, and validates the documented response stream. It does not claim custom enforcement inside Primus's remote connection.

Primary references checked on 20 December 2026.

- [SDK input and execution option types](https://github.com/primus-labs/zktls-core-sdk/blob/main/src/index.d.ts), source blob `beab4e62891aa10eb0122e281289a45debae5c15`.
- [SDK parameter assembly](https://github.com/primus-labs/zktls-core-sdk/blob/main/src/assembly_params.ts).
- [Primus ProxyTLS network assumptions](https://docs.primuslabs.xyz/primus-network/tech-intro/).
- [OWASP SSRF destination and redirect controls](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

The earlier proposed requirement for a custom relay enforcement interface was removed with the owner's approval. [Primus SDK issue 22](https://github.com/primus-labs/zktls-core-sdk/issues/22) remains historical research, not a launch dependency. No additional relay or egress deployment is part of milestone 3.

The current public proof evidence uses WASM/ProxyTLS. Production must follow the agreed Vercel deployment pattern. Changes to that architecture or additional infrastructure require user approval before implementation.

## Live WASM connection observation

On 21 December 2026 (Europe/Samara), a fixed public JSONPlaceholder request ran through the unmodified Core SDK 0.3.9 WASM/ProxyTLS path. An observer recorded only WebSocket destination names, frame sizes, frame tags and the location of the known public source hostname. It did not change request bytes or record raw frames, TLS payloads or credentials.

The trace shows `/algorithm-proxy` and `/algoproxy` connections to the Primus relay, with the public source hostname present in the first source-proxy frame. The original proof retains the requested HTTPS URL and selected title. Local SDK verification succeeded, and the existing Base verifier accepted it at block `73037064`. [Sanitized trace and original public proof](evidence/primus-proxy-transport.json).

This is a positive observation of the standard transport path. It does not establish the relay's destination IP. Response limits are now enforced on the actual SDK stream as described below; custom remote IP control is outside the revised approved scope.

The upstream source-connection question was investigated before the owner simplified the requirements. No SDK mode, relay protocol, Vercel project setting or deployment architecture was changed during that investigation.

## Implemented HTTP stream guard

The SDK's documented `stream` and `onProgress` options expose the actual HTTP response bytes. Live qualification confirmed that the callback includes the status line, header section and body, including a header/body split across separate callbacks. `src/server/httpResponseGuard.ts` validates those bytes without a separate fetch.

The guard rejects redirects, unsuccessful status, non-JSON MIME types, compressed content, malformed or ambiguous framing, duplicate critical headers, incomplete bodies, extra responses, invalid UTF-8/JSON and duplicate decoded JSON keys. It bounds header, body and wire bytes, chunk count, nesting and total property names. It supports Content-Length, bounded chunked bodies without trailers and close-delimited bodies completed by the SDK. A failure remains terminal even if a caller swallows the callback error. `finish()` is required before accepting the proof and exports only policy metadata.

The operator command `npm run qualify:primus` integrates the guard with the pinned WASM/ProxyTLS SDK. A progress callback rejection alone is insufficient cancellation: the worker sends a sanitized failure and exits, and its parent terminates the isolated process. The controller must apply the same hard-stop rule in a production transport.

The live guarded public proof passed the existing Base verifier at block `73211379`. Its actual response was HTTP 200, `application/json`, 1,107 wire bytes and 83 body bytes. [Original proof and guard metadata](evidence/primus-http-response.json). The ten dedicated guard tests exercise split streams, framing, redirects, compression, size, parser budgets and diagnostic privacy. Guard metadata is service-observed and is not added to or represented as a field signed by Primus.

The owner-directed Base-only demonstration uses Primus for attestation and the existing external DNS/payment providers for their respective functions. No alternative runtime has been provisioned or enabled. [The approved review](BASE_DEMO_REVIEW.md) records removal of custom source IP pinning and isolated direct-egress infrastructure. These are removed requirements, not controls represented as implemented.

## Response-format regression

The first public test used this repository's raw JSON file served by `raw.githubusercontent.com`. It was delivered as `text/plain`. The observed signed SDK output placed the complete response body under each requested field and used empty `parseType` strings. The receipt guard rejected the result, and it was not published as a verified field receipt. `fixtures/public-source.json` is retained as the public non-JSON-content-type regression input.

The positive proof test uses a confirmed `application/json` response from JSONPlaceholder. It yielded the requested scalar fields, while equality/threshold assertions produced signed conditions and empty data. Production source qualification must enforce the supported response representation on the actual attestation path. A valid signature alone does not establish that an arbitrary endpoint produced the selected JSON fields or a safe receipt disclosure.

## DNS takeover boundary

DNSSEC authenticates DNS records when the provider's zone and validating resolver support it. Domain-owner compromise can still produce DNS records and certificates controlled by the attacker. AttestDNS revalidates source answers, enforces configured origin-wide suspension/DNSSEC rules and checks the signed source and claims. Consumers still choose which provider they trust. AttestDNS does not advertise universal DNS-hijack prevention.
