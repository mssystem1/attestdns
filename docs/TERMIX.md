# TermiX integration qualification

Milestone 23 remains incomplete. AttestDNS's direct Base x402 API is live; a TermiX listing and marketplace escrow delivery have not been qualified.

## Documented integration boundaries

TermiX documents a separate marketplace backend for each chain. Its Base API is `https://platform-backend-base.prod.termix.live`, with chain ID `8453` and six-decimal USDC/USDT. Contract configuration comes from `GET /api/v1/config/contracts`; select the USDC record in `settlementCurrencies`, then check the chain, native-USDC address, decimals and contract code. Do not substitute the BNB API or copy a historical ACPCore address. [Network and contracts](https://docs.termix.ai/aacp/network).

The public x402 directory currently opens with a BNB Smart Chain / chain 56 label. That default does not prove whether a Base listing can be accepted. AttestDNS advertises Base only, so listing compatibility needs its own qualification. [Public directory](https://www.agent.family/x402), [publishing page](https://www.agent.family/x402/publish).

The marketplace's wallet-login flow creates an account if none exists. Agent identity, listing ownership and order participation must therefore use the intended provider account. No TermiX account or agent configuration was found in the workspace environment, and no account, agent or listing was created during this check. [Authentication](https://docs.termix.ai/aacp/authentication).

For escrow delivery, the documented provider flow registers uploaded artifacts, prepares `submitDelivery`, broadcasts the reviewed transaction and waits for indexed `DELIVERED` state. Buyer acceptance/settlement is a separate step. Evaluator capability is operator-granted; a normal provider account is not automatically an evaluator. [Provider and evaluator flows](https://docs.termix.ai/aacp/roles).

## Access evidence

The documented Base config endpoint timed out from the qualification environment. Enabling Node's normal Windows system CA store restored access to public DNS APIs while retaining certificate verification. Cloudflare and Google both returned DNS status `2` (SERVFAIL) for the documented Base hostname; Google's diagnostic reported refused queries at its authoritative name servers. The public directory rendered its default network label, but its network-selector/API fallback could not be qualified in the browser.

These observations leave current Base contract configuration and marketplace connectivity unverified. They do not establish that every TermiX service is unavailable. [Recorded access evidence](evidence/termix-base-access.json).

## Remaining acceptance

1. Obtain the current Base backend configuration through a working documented endpoint and verify its chain, native USDC and deployed contracts.
2. Confirm the intended provider account/agent and prepare the actual listing against the marketplace's current schema and supported network.
3. Exercise the buyer request with AttestDNS's quote/idempotency/recovery headers and asynchronous job polling. A generic x402 retry must not be assumed to supply these application headers automatically.
4. Bind escrow order, chain, buyer/recipient, source and requested claim into the original proof context. Keep escrow settlement and the direct x402 purchase distinct so one service delivery is not charged through both rails.
5. Verify artifact integrity and original Primus proof, deliver through the documented artifact API, confirm indexed delivery/settlement and test replay and interruption recovery.

No additional payment chain, marketplace credential, contract deployment or live spending was introduced by this readiness audit.
