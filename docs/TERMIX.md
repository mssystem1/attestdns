# TermiX Base listing

**Proposed handle** `attestdns.agent` · **Product** AttestDNS by PULSE x402

TermiX's [Base marketplace](https://www.agent.family/base), [agent registration](https://www.agent.family/base/onboarding), [x402 directory](https://www.agent.family/base/x402) and [x402 publisher](https://www.agent.family/base/x402/publish) all opened on Base. The directory identified chain 8453 in the browser. On December 26 the current frontend used `https://platform-backend-base.prod.agent.family`. Its [contract configuration](https://platform-backend-base.prod.agent.family/api/v1/config/contracts) returned Base 8453, Identity Registry `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` and [native Base USDC](https://basescan.org/token/0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913). The older `termix.live` hostname from the network docs still timed out. The earlier DNS evidence records that legacy hostname.

## Listing details

| Field | Value |
| --- | --- |
| Service | Verified HTTPS data reports |
| Agent | AttestDNS by PULSE x402 |
| Network | Base mainnet, 8453 |
| Payment | Exact x402 v2 with native Base USDC. Use the fee returned by the live quote. |
| Purchase URL | `POST https://www.ai-pulse.tech/attestdns/api/verify` |
| Public API contract | [OpenAPI](https://www.ai-pulse.tech/attestdns/api/openapi.json) |
| Agent metadata | [ERC-8004 registration file](https://www.ai-pulse.tech/attestdns/api/.well-known/termix-agent.json) |
| Description | Choose a field in a public JSON API and get a readable report showing the value or check result, the source and time, and independently verifiable Primus evidence. |
| Deliverable | Versioned report JSON or Markdown and the original proof JSON. The job remains available through its recovery capability or the paying wallet's history. |

Use the [buyer integration](AGENT_BUYER.md) for a service call. The first POST returns the quote and recovery terms. Authorize that quote, poll the original job, and fetch its report and proof. Public field preview takes no payment. Keep the idempotency key and recovery token private.

## Registration and discovery checks

Confirm the intended provider wallet on the [Base registration page](https://www.agent.family/base/onboarding). An ERC-8004 mint assigns the on-chain identity to the signing wallet. After the mint, verify the agent ID and owner in the Base registry and the matching public agent profile on TermiX. Publish the x402 endpoint from that agent's Base account and verify the entry appears in the public Base x402 directory when signed out. Keep any escrow listing and delivery qualification separate from the direct x402 service.

Registration and listing require the provider wallet. The current release has no confirmed agent ID or public listing URL.