# HTTPS and Primus transport qualification

## Implemented request gate

`src/server/sourcePolicy.ts` runs before the `/verify` handler can produce an x402 quote or invoke a proof engine. It binds the canonical HTTPS source, method, headers, body, requested claims, recipient, verifier network, template/profile revision, credential reference and policy version into a SHA-256 request identifier. Source query ordering and encoded path/query values are preserved. A new DNS answer is required on each preparation.

Public requests use GET and service-generated JSON/identity headers. Registered read-only profiles can resolve approved inputs into a bounded POST request on their configured origin and path. User-supplied cookies, PULSE sessions and payment headers cannot become upstream headers. Credential insertion is reserved for owner-authorized source grants.

The gate rejects non-HTTPS URLs, alternate ports, userinfo, fragments, dot segments, control bytes, ambiguous IPv4 syntax, reserved names, special-use IPv4/IPv6 and mixed public/private DNS answers. IPv6 is restricted to global unicast with special-purpose and documentation blocks excluded. This deliberately conservative policy may reject special-purpose services that are globally reachable.

Preparation has a configurable deadline and concurrency bound. DNS cancellation releases resolver work. The HTTP gate rate limits preparation by socket identity and bounds its identity map. It does not trust a body recipient or incoming `X-Forwarded-For` as an authenticated rate-limit identity. Stable source errors include the request identifier and do not echo URLs, credentials or resolver exceptions.

The Node resolver does not expose authenticated DNSSEC status. Profiles requiring DNSSEC remain unavailable under this resolver. A validating resolver adapter must return an authenticated `secure` result before those profiles can proceed. A caller cannot set this result in the HTTP body.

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

The documented native MPC mode with `noProxy=true` is also being evaluated for a controlled direct connection. It must retain the same source TLS identity and pass production egress/response-limit acceptance. Local Windows native compilation was attempted and stopped because the C++ build workload is absent. No system toolchain or firewall settings were changed. CI separately builds and loads the supplied native binding on Ubuntu; that build alone does not qualify its network path. The default live proof evidence remains WASM/ProxyTLS.

## Response-format regression

The first public test used this repository's raw JSON file served by `raw.githubusercontent.com`. It was delivered as `text/plain`. The observed signed SDK output placed the complete response body under each requested field and used empty `parseType` strings. The receipt guard rejected the result, and it was not published as a verified field receipt. `fixtures/public-source.json` is retained as the public non-JSON-content-type regression input.

The positive proof test uses a confirmed `application/json` response from JSONPlaceholder. It yielded the requested scalar fields, while equality/threshold assertions produced signed conditions and empty data. Production source qualification must enforce the supported response representation on the actual attestation path. A valid signature alone does not establish that an arbitrary endpoint produced the selected JSON fields or a safe receipt disclosure.

## DNS takeover boundary

DNSSEC and destination pinning address distinct risks. DNSSEC authenticates DNS records when the provider's zone and resolver support it. Pinning ensures the connection follows the validated destination decision. Domain-owner compromise can still produce DNS records and certificates controlled by the attacker. Registered-source suspension, change monitoring and consumer source policy remain necessary. AttestDNS must not advertise universal DNS-hijack prevention.
