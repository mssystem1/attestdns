# HTTPS and Primus transport qualification

## Implemented request gate

`src/server/sourcePolicy.ts` runs before the `/verify` handler can produce an x402 quote or invoke a proof engine. It binds the canonical HTTPS source, method, headers, body, requested claims, recipient, verifier network, template/profile revision, credential reference and policy version into a SHA-256 request identifier. Source query ordering and encoded path/query values are preserved. A new DNS answer is required on each preparation.

Public requests use GET and service-generated JSON/identity headers. Registered read-only profiles can resolve approved inputs into a bounded POST request on their configured origin and path. User-supplied cookies, PULSE sessions and payment headers cannot become upstream headers. Credential insertion is reserved for owner-authorized source grants.

The gate rejects non-HTTPS URLs, alternate ports, userinfo, fragments, dot segments, control bytes, ambiguous IPv4 syntax, reserved names, special-use IPv4/IPv6 and mixed public/private DNS answers. IPv6 is restricted to global unicast with special-purpose and documentation blocks excluded. This deliberately conservative policy may reject special-purpose services that are globally reachable.

Preparation has a configurable deadline and concurrency bound. DNS cancellation releases resolver work. The HTTP gate rate limits preparation by socket identity and bounds its identity map. It does not trust a body recipient or incoming `X-Forwarded-For` as an authenticated rate-limit identity. Stable source errors include the request identifier and do not echo URLs, credentials or resolver exceptions.

The default now uses the fixed, keyless Cloudflare filtering DoH API. It queries A/AAAA with checking enabled, validates both responses, bounds JSON/records/CNAME chains and propagates cancellation. The validating resolver's authenticated-data flags determine `secure` versus `insecure`; required DNSSEC rules remain enforced by source origin. A caller cannot set this result or choose a resolver in the HTTP body. `npm run check:sources` passes the actual default source policy against signed, blocked and failed-resolution public fixtures. [DNS implementation and evidence](DNS.md).

Source suspension and DNSSEC requirements follow the canonical HTTPS origin. They apply across templates, direct URLs, profile aliases and alternate or percent-encoded paths on that origin. Profile origin configuration is normalized and validated at construction. Suspension is checked both before and after asynchronous DNS work. Other origins are unaffected. Policy version `attestdns-https-v2` introduced sorted applicable source-rule IDs, revisions and DNSSEC requirements in the immutable request hash. Revision `attestdns-https-v3` retains those bindings and identifies the filtering DoH default.

## Actual connection requirement

DNS checks in this gate do not pin the later Primus connection. Live dynamic-URL execution remains unavailable until the production transport passes the following acceptance evidence.

1. The selected attestor/relay enforces the approved public destination during connection establishment and every retry. It rejects a private or mixed address set at that boundary.
2. TLS remains between the attesting client and original provider. SNI, hostname verification and signed URL name that provider.
3. Redirects are rejected by the actual source transport. An approved redirect flow must repeat policy validation and scope credentials to each origin.
4. Connection and response deadlines, streamed bytes, decompression, parser complexity and per-owner/per-source work limits are enforced while execution is running. A timeout cancels the underlying process and network work.
5. An isolated worker cannot reach PULSE databases, cloud metadata, localhost services or internal networks. Worker network policy also controls its permitted vendor services.
6. Controlled public/private, address-change, redirect, invalid-certificate, oversized-response and cancellation fixtures run through the same Primus connection path. Failed cases produce no payment settlement.

## SDK findings

Inspected package — `@primuslabs/zktls-core-sdk` version `0.3.9`, pinned in the lock file.

The package's `dist/assembly_params.js` preserves the requested hostname and passes `proxyUrl` to the algorithm. Its `noProxy` switch clears that proxy only in MPC mode. The default ProxyTLS mode uses the attestor relay, so setting `noProxy` in a request does not establish destination pinning there.

`startAttestation` accepts algorithm/relay URL overrides and execution options. The published options have no destination-address pin, DNS connector, redirect limit or response-byte limit. An alternate relay URL alone provides no evidence that the relay enforces this source policy or is compatible with Primus's attestor requirements. Request preparation therefore cannot be marked as complete transport enforcement.

Primary references checked on 20 December 2026.

- [SDK input and execution option types](https://github.com/primus-labs/zktls-core-sdk/blob/main/src/index.d.ts), source blob `beab4e62891aa10eb0122e281289a45debae5c15`.
- [SDK parameter assembly](https://github.com/primus-labs/zktls-core-sdk/blob/main/src/assembly_params.ts).
- [Primus ProxyTLS network assumptions](https://docs.primuslabs.xyz/primus-network/tech-intro/).
- [OWASP SSRF destination and redirect controls](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

Qualification requires a supported attestor/relay enforcement interface or a documented compatible deployment whose controls can be exercised. This is recorded as an external integration requirement. It does not prevent implementing and testing the remaining product modules. The source-policy gate and a normal HTTPS fetch cannot supply this evidence for the remote Primus connection.

The current public proof evidence uses WASM/ProxyTLS. Production must follow the agreed Vercel deployment pattern. Changes to that architecture or additional infrastructure require user approval before implementation.

## Live WASM connection observation

On 21 December 2026 (Europe/Samara), a fixed public JSONPlaceholder request ran through the unmodified Core SDK 0.3.9 WASM/ProxyTLS path. An observer recorded only WebSocket destination names, frame sizes, frame tags and the location of the known public source hostname. It did not change request bytes or record raw frames, TLS payloads or credentials.

The trace shows `/algorithm-proxy` and `/algoproxy` connections to the Primus relay, with the public source hostname present in the first source-proxy frame. The original proof retains the requested HTTPS URL and selected title. Local SDK verification succeeded, and the existing Base verifier accepted it at block `73037064`. [Sanitized trace and original public proof](evidence/primus-proxy-transport.json).

This is a positive test of the actual transport path. It does not establish which IP the remote relay connected to, its redirect policy, response/decompression limits or rejection of a changed DNS answer. Those remain required acceptance evidence. Neither observer instrumentation nor a Vercel-side DNS lookup can supply the remote connection's enforcement policy.

The supported integration question is whether Primus provides a source-connection policy API or a documented compatible relay interface for these controls. No SDK mode, relay protocol, Vercel project setting or deployment architecture was changed during this investigation.

## Implemented HTTP stream guard

The SDK's documented `stream` and `onProgress` options expose the actual HTTP response bytes. Live qualification confirmed that the callback includes the status line, header section and body, including a header/body split across separate callbacks. `src/server/httpResponseGuard.ts` validates those bytes without a separate fetch.

The guard rejects redirects, unsuccessful status, non-JSON MIME types, compressed content, malformed or ambiguous framing, duplicate critical headers, incomplete bodies, extra responses, invalid UTF-8/JSON and duplicate decoded JSON keys. It bounds header, body and wire bytes, chunk count, nesting and total property names. It supports Content-Length, bounded chunked bodies without trailers and close-delimited bodies completed by the SDK. A failure remains terminal even if a caller swallows the callback error. `finish()` is required before accepting the proof and exports only policy metadata.

The operator command `npm run qualify:primus` integrates the guard with the pinned WASM/ProxyTLS SDK. A progress callback rejection alone is insufficient cancellation: the worker sends a sanitized failure and exits, and its parent terminates the isolated process. The controller must apply the same hard-stop rule in a production transport.

The live guarded public proof passed the existing Base verifier at block `73211379`. Its actual response was HTTP 200, `application/json`, 1,107 wire bytes and 83 body bytes. [Original proof and guard metadata](evidence/primus-http-response.json). The ten dedicated guard tests exercise split streams, framing, redirects, compression, size, parser budgets and diagnostic privacy. Guard metadata is service-observed and is not added to or represented as a field signed by Primus.

Source IP pinning and isolated direct egress have not been qualified. A supported-interface question was posted with the product owner's approval as [Primus SDK issue 22](https://github.com/primus-labs/zktls-core-sdk/issues/22). On 21 December 2026 the owner rejected the native MPC/Vercel Sandbox proposal and directed a simpler Base-only E2E demonstration using Primus for attestation and other services for source checks/payments. No alternative runtime has been provisioned or enabled. [The current review](BASE_DEMO_REVIEW.md) records a live keyless external DNS check and proposes correcting milestone 3's responsibility boundary. A DNS API result does not establish enforcement on Primus's relay; the original connection-pinning requirement is not marked complete or silently removed.

## Response-format regression

The first public test used this repository's raw JSON file served by `raw.githubusercontent.com`. It was delivered as `text/plain`. The observed signed SDK output placed the complete response body under each requested field and used empty `parseType` strings. The receipt guard rejected the result, and it was not published as a verified field receipt. `fixtures/public-source.json` is retained as the public non-JSON-content-type regression input.

The positive proof test uses a confirmed `application/json` response from JSONPlaceholder. It yielded the requested scalar fields, while equality/threshold assertions produced signed conditions and empty data. Production source qualification must enforce the supported response representation on the actual attestation path. A valid signature alone does not establish that an arbitrary endpoint produced the selected JSON fields or a safe receipt disclosure.

## DNS takeover boundary

DNSSEC and destination pinning address distinct risks. DNSSEC authenticates DNS records when the provider's zone and resolver support it. Pinning ensures the connection follows the validated destination decision. Domain-owner compromise can still produce DNS records and certificates controlled by the attacker. Registered-source suspension, change monitoring and consumer source policy remain necessary. AttestDNS must not advertise universal DNS-hijack prevention.
