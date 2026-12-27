# Source DNS screening

`src/server/sourcePolicy.ts` now uses the fixed Cloudflare malware/phishing-filtering DoH endpoint through `src/server/dohResolver.ts`. Primus is not called for these checks. No API key or additional runtime is required.

## Integration

```ts
createSourceDnsResolver(options?: {
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
}): ResolveSource
```

The default `SourcePolicy` uses this resolver. Existing callers can supply a resolver through `new SourcePolicy({ resolve })`; tests use that boundary without changing any global fetch implementation or allowing user-supplied resolver URLs. These are server construction options, not HTTP request fields. The source API body cannot change the provider or its DNSSEC result.

Only the canonical source hostname is sent to `https://security.cloudflare-dns.com/dns-query`. A and AAAA requests run concurrently with `cd=0`, `do=1` and `Accept: application/dns-json`. No source path/query, header, body, cookie, payment signature or credential is forwarded. Requests reject redirects and use no client-side response cache.

Default resolver limits are a three-second deadline, 64 KiB decoded JSON per query, 2,048 stream chunks per query, 256 answer records per query, 16 CNAME nodes and 64 combined destination addresses. Deadline and byte budgets can be overridden at server construction. Source preparation defaults to four seconds, 16 preparations globally, two per source origin and one per server-verified owner when available. All slots release on cancellation, deadline and failure; identity maps contain only active work. Anonymous request rates are bounded separately without trusting a body recipient. Cancellation aborts pending HTTP work; failure cancels the sibling query. No unfiltered or system-DNS fallback bypasses a failed check.

Question names/types, response status, truncation, checking-disabled flag, records, TTLs and address families are validated. Addresses must belong to the queried name's CNAME chain. CNAME loops and conflicting/unrelated answers fail. Destination policy still rejects private, loopback, link-local, multicast and special-use addresses across both families. The shortest CNAME/address TTL is used and elapsed query time is deducted before returning the result. Each source preparation performs fresh resolver requests.

Public IP-literal sources still go through the existing address policy; there is no hostname to query, and their DNSSEC state is `unavailable`.

## DNSSEC and errors

Both responses must carry the validating resolver's authenticated-data flag to return `dnssec: secure`. Otherwise a successful answer is `insecure`; it is not mislabeled as a DNSSEC failure. Registered source origins requiring DNSSEC reject anything other than `secure`. SERVFAIL rejects the entire lookup, including when the other family succeeds. The JSON API does not provide a consistently structured DNSSEC failure reason, so SERVFAIL returns a general resolution error rather than inventing a diagnosis.

| Condition | API code |
| --- | --- |
| Filtering/sink address such as `0.0.0.0` or `::` | `source_domain_blocked` |
| Forbidden address returned by a successful lookup | `source_forbidden_destination` |
| Required DNSSEC authentication absent | `source_dnssec_failed` |
| SERVFAIL, NXDOMAIN, malformed/oversized reply or resolver outage | `source_dns_failed` |
| Resolver/preparation deadline | `source_timeout` |
| Cancelled preparation | `source_cancelled` |

HTTP errors contain the existing request identifier and `paymentState: not_requested`. They disclose no raw resolver diagnostics or sensitive source URL fields. Rejected checks never invoke the quote/proof handler.

For paid connection reports, the job stores when the filtering resolver allowed the lookup. The report shows the malware and phishing screening observation alongside DNSSEC and HTTPS findings. An allowed lookup means this provider returned no block at that time. A successful DNSSEC check authenticates the DNS data and leaves the site's trustworthiness for the buyer to evaluate. Archived reports without saved filter provenance identify that result as unavailable. [How Cloudflare filtering works](https://developers.cloudflare.com/1.1.1.1/setup/) · [What DNSSEC authenticates](https://www.icann.org/resources/pages/dnssec-what-is-it-why-important-2019-03-05-en).

## Reproducible evidence

`npm run check:sources` tests the actual default `SourcePolicy` against three fixed public test names. It performs no source-page fetch, Primus attestation, buyer payment or transaction. [Recorded live result](evidence/source-dns-screening.json): signed public IPv4/IPv6 answers accepted; Cloudflare's benign malware test blocked; the deliberately broken DNSSEC test failed resolution.

Thirteen tests use local HTTP fixtures and the real API entry point. They cover hostname privacy, unsigned/required DNSSEC, blocked and mixed/private answers, NODATA versus NXDOMAIN/SERVFAIL, CNAME chains and TTLs, malformed/oversized responses, redirect rejection, deadline, actual cancellation and concurrency-slot release.

## Boundary

These results are application-observed source screening, separate from Primus-signed fields. On 21 December 2026 the owner approved removing custom control/pinning of Primus's remote connection and native-MPC/Vercel Sandbox infrastructure. Milestone 3 uses these source checks plus the standard SDK and guarded proof validation. It does not promise universal DNS-hijack protection or need a reply from Primus to proceed.

Policy revision `attestdns-https-v3` identifies this filtering resolver default. Existing source-origin rules and exact request/claim/recipient binding remain in the request hash. Earlier v2 evidence remains historical evidence of the origin-rule change.

Provider references: [filtering endpoint and benign test domain](https://developers.cloudflare.com/1.1.1.1/setup/), [JSON DoH contract](https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/dns-json/).
