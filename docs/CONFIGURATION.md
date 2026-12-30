# Configuration ownership and milestones

## Implemented configuration

AttestDNS loads `PRIMUS_APP_ID_ATTESTDNS`, `PRIMUS_APP_SECRET_ATTESTDNS`, `ATTESTDNS_HOST`, `ATTESTDNS_PORT`, the verifier/RPC allowlist in `src/server/verifierConfig.ts`, and the explicit payment allowlist in `src/server/paymentConfig.ts`. The loader reads the product environment and, within the PULSE workspace, the workspace `.env`. Process values take precedence. Credentials remain server-side. `npm run check:env` reports only presence and format.

`ATTESTDNS_VERIFIER_NETWORKS` selects Base, Arbitrum or X Layer candidates. `ATTESTDNS_BASE_VERIFIER_ADDRESS`, `ATTESTDNS_ARBITRUM_VERIFIER_ADDRESS` and `ATTESTDNS_XLAYER_VERIFIER_ADDRESS` default to the published Primus enterprise deployments. Existing `BASE_RPC_URL`, `BASE_RPC_FALLBACK_URL`, `ARBITRUM_RPC_URL`, `ARBITRUM_RPC_FALLBACK_URL`, `X_LAYER_RPC` and `X_LAYER_RPC_FALLBACK` are loaded for these read calls. `npm run check:verifiers` independently checks a candidate's chain ID and deployed code. Successful real proof verification remains a separate milestone requirement.

The current product catalog advertises no live payment network. Supplying a facilitator key or an RPC variable alone must never enable charging. Source transport, the payment adapter and durable recovery must qualify before a paid rail appears in the catalog.

## Base payment configuration and provider check

These settings are implemented. They configure the payment candidate; they do not enable the paid API.

| Variable | Meaning |
| --- | --- |
| `ATTESTDNS_ENABLED_NETWORKS` | Empty by default. Set `base` for the web checkout and Base API. Add `bnb` to enable the USDT marketplace endpoint. |
| `ATTESTDNS_PAY_TO_ADDRESS` | Explicit nonzero payment recipient for the enabled payment networks. |
| `ATTESTDNS_PRICE_USDC` | Fee in real USDC, for example `0.01`. Positive decimal with at most six fractional digits. Exact integer conversion produces x402 atomic units (`0.01` → `10000`); extra precision is rejected rather than rounded. Replaces `ATTESTDNS_PRICE_ATOMIC`. |
| `ATTESTDNS_PRICE_USDT` | BNB marketplace fee in USDT. The decimal `0.01` converts to `10000000000000000` atomic units. |
| `BNB_RPC_URL`, `BNB_RPC_FALLBACK_URL` | Optional HTTPS BNB reads for settlement confirmation. Defaults to PublicNode. PayAI provides BNB x402 verification and settlement. |
| `ATTESTDNS_PAYMENT_TIMEOUT_SECONDS` | Quote/payment authorization expiry in seconds, 30–900; default `300` = five minutes. It allows time for the wallet prompt, proof generation and settlement. |
| `ATTESTDNS_PUBLIC_ORIGIN` | Canonical HTTPS service origin; default `https://ai-pulse.tech`. The quote resource is `/attestdns/api/verify`. No credentials, query, fragment, alternate port or non-root path. |
| `CDP_FACILITATOR_URL` | Only `https://api.cdp.coinbase.com/platform/v2/x402` is permitted, with an optional trailing slash. Credentials cannot be directed to an arbitrary host/path. |
| `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET` | Existing PULSE CDP credentials. Supports the existing 64-byte Ed25519 and P-256 PKCS8 PEM formats, including escaped PEM newlines. |
| `BASE_RPC_URL`, `BASE_RPC_FALLBACK_URL` | Same bounded HTTPS configuration as verifier reads. Every fallback must identify Base before asset reads. |

Run `npm run check:payments` with the provider credentials configured. It can check the shared provider before `ATTESTDNS_ENABLED_NETWORKS` is set. The command performs only `eth_chainId`, `eth_getCode`, `eth_call` and an authenticated `GET /supported`. It checks native Base USDC bytecode, six decimals, the `authorizationState` view, x402 v2 `exact` Base support and valid facilitator signer addresses. CDP's supported response does not establish per-asset settlement success. The command does not call `/verify`, `/settle`, approve tokens or send a transaction.

`src/server/pulseCdpAuth.ts` reuses PULSE's `packages/payments/src/cdpAuth.ts` unchanged. The repository exporter checks that the copy matches the canonical PULSE helper. The same helper is included in the standalone product, rather than depending on an unavailable workspace package. Provider requests reject redirects, enforce JSON response limits and a bounded deadline, support cancellation and report sanitized failure codes. Fifteen tests cover payment configuration and provider behavior through local HTTP fixtures.

The live read-only check passed for the configured PULSE provider: Base chain ID 8453, native USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, six decimals, authorization-state read and CDP v2 `exact` support. It submitted zero buyer payments. Product payment configuration was disabled. This evidence does not qualify an actual purchase, settlement recovery or zero buyer ETH.

## Payment and RPC responsibility

Milestone 2 owns the documented configuration contract. Milestone 8 implements the Base x402 adapter, its startup validation and capability checks. Milestone 9 implements durable settlement recovery. Milestones 19–22 add each remaining rail's actual payment and recovery acceptance. Milestone 13 connects the PULSE network selector and Wallet & funding drawer.

The following names are found in PULSE's actual configuration and runtimes. Base provider fields listed above are loaded. Other facilitator and persistence fields remain reuse references until their adapter milestones implement them; those examples remain commented in `.env.example`.

| Concern | Existing PULSE variables | AttestDNS milestone |
| --- | --- | --- |
| Payment recipient and rail selection | `PAY_TO_ADDRESS`, `ENABLED_NETWORKS`, network feature flags | 8, then 19–22 |
| Base facilitator | `CDP_FACILITATOR_URL`, `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `FEATURE_BASE_PAYMENTS` | 8 |
| Base RPC | `BASE_RPC_URL`, `BASE_RPC_FALLBACK_URL` | 4 verifier read, 8 settlement checks |
| Arbitrum facilitator | Same CDP credentials, `FEATURE_ARBITRUM_PAYMENTS` | 19 |
| Arbitrum RPC | `ARBITRUM_RPC_URL`, `ARBITRUM_RPC_FALLBACK_URL` | 19 |
| X Layer facilitator | `OKX_FACILITATOR_URL`, `OKX_API_KEY`, `OKX_SECRET_KEY`, `OKX_PASSPHRASE` | 20 |
| X Layer RPC | `X_LAYER_RPC`, `X_LAYER_RPC_FALLBACK` | 20 |
| Robinhood settlement | `FEATURE_ROBINHOOD_PAYMENTS`, `ROBINHOOD_FACILITATOR`, `ROBINHOOD_FACILITATOR_PRIVATE_KEY`, `ROBINHOOD_FACILITATOR_MAX_GAS_ETH` | 21 |
| Robinhood RPC and signer-isolation check | `ROBINHOOD_RPC_URL`, `ROBINHOOD_PULSE_REGISTRY_ADDRESS` | 21 |
| Arc Gateway | `FEATURE_ARC_PAYMENTS`, `CIRCLE_GATEWAY_ENABLED`, `CIRCLE_GATEWAY_MAINNET_URL`, `CIRCLE_GATEWAY_ACCEPTED_NETWORKS` | 22 |
| Arc RPC | `ARC_RPC_URL`, `ARC_RPC_FALLBACK_URL` | 22 |
| Durable jobs/payment journal | `QUEUE_PROVIDER`, `REDIS_URL`, or permitted `KV_REST_API_URL` / `KV_REST_API_TOKEN`; separate product namespace | 9 |
| Browser payment recipient and enabled chains | `VITE_PAY_TO_ADDRESS`, `VITE_ENABLED_NETWORKS`, host-reviewed product quote | 13 |

AttestDNS owns its fee, recipient, enabled-rail policy, quote lifetime, service origin, persistence namespace and retention. The Base candidate uses the explicit product settings above. Quote construction and authorization verification now have local interoperability tests; settlement execution, durable recovery and funded acceptance remain separate work. Shared facilitator credentials are reused through the PULSE integration boundary. Another PULSE route's price or recipient override is not accepted as an oracle quote.

## Base quote and authorization implementation

`createBasePaymentQuote(configuration, source, idempotencyKey, now?)` binds the prepared request hash and recipient to exact Base/native-USDC terms and a canonical resource URL. `verifyBasePayment(...)` checks the standard x402 v2 envelope, authorization fields and expiry, then calls a verification-only CDP adapter using the unchanged PULSE authentication helper. It accepts the facilitator-verified payer as identity and returns a stable authorization identity for milestone 9's atomic claim. It does not infer ownership from the receipt recipient or call `/settle`.

Ten payment tests and six provider HTTP tests cover standard off-chain authorization, altered financial/resource/request terms, malformed numbers, expiry, identity, duplicate authorization identity, immutable inputs, provider declines, authentication, redacted errors, redirects, byte/deadline limits and cancellation. Nine configuration tests include canonical origins, exact USDC conversion, precision bounds and rejection of a legacy atomic-only setting. PULSE's installed x402 2.20.0 client also produced an authorization accepted by the product's x402 2.34.0 adapter with an independently valid typed signature; this local interoperability check submitted no provider request or transaction. Actual payment and recovery acceptance remain milestones 8 and 9.

Set `ATTESTDNS_PRICE_USDC=0.01` for a 0.01-USDC fee. The API still uses the standard x402 atomic amount `10000`; conversion uses integer arithmetic. Update the old environment key to `ATTESTDNS_PRICE_USDC` rather than placing `0.01` under a key named `ATTESTDNS_PRICE_ATOMIC`. The workspace configuration was migrated without changing the effective fee or other environment values. `ATTESTDNS_PAYMENT_TIMEOUT_SECONDS=300` remains in seconds at the owner's direction.

## Provider and asset mapping

| Network | Chain ID | PULSE payment asset | Existing provider |
| --- | --- | --- | --- |
| Base | 8453 | Native USDC | CDP |
| Arbitrum | 42161 | Native USDC | CDP |
| X Layer | 196 | USDT0 | OKX |
| Robinhood | 4663 | USDG | PULSE self-hosted facilitator |
| Arc | 5042 | ERC-20 USDC / Gateway balance | Circle Gateway |

There is no assumed single facilitator for all five rails. Robinhood's current production PULSE runtime requires its dedicated signer and durable Redis journal. Arc's Gateway batching and spendable balance have their own lifecycle. AttestDNS must preserve those distinctions in quote construction, progress, settlement evidence and recovery.

## Startup and runtime validation

For every enabled rail, require a valid nonzero recipient, bounded atomic fee, exact chain/asset/decimals, permitted facilitator origin and required credentials. Probe `eth_chainId` against the configured network. Confirm the facilitator's supported scheme/network/asset and durable journal readiness before advertising a live payment option. A configuration error produces an unavailable capability, with no automatic mock payment or alternate provider fallback.

Keep facilitator credentials, relayer keys, credential-bearing RPC URLs and persistence credentials server-side. Browser network switching uses PULSE's public network metadata. Existing `apps/web/src/networks.ts` uses explicit public RPCs; backend RPC environment overrides do not automatically update the browser's wallet chain parameters. Milestone 13 must test the integrated metadata and switching behavior.

Base/Arbitrum payment authorization is an off-chain EIP-712 signature. The facilitator submits settlement and funds transaction gas. Funding swaps and Arc Gateway deposits have their own explicit wallet approvals. Environment readiness does not replace the zero-ETH funded acceptance test.

## Source references in PULSE

- `packages/config/src/index.ts`, `EnvSchema`, CDP/Arc/Robinhood validation and `loadConfig`.
- `packages/config/src/networks.ts`, `NETWORK_REGISTRY`.
- `packages/payments/src/cdpMiddleware.ts`, `createCdpPaymentMiddleware(cfg: AppConfig)`.
- `packages/payments/src/cdpAuth.ts`, `createCdpJwt(input: { keyId: string; keySecret: string; method: string; host: string; path: string })` and `createCdpAuthHeaders(url: string, keyId: string, keySecret: string)`; exact helper reused in this standalone product.
- `packages/payments/src/okxMiddleware.ts`, `createOkxPaymentMiddleware(cfg: AppConfig)`.
- `apps/api/src/robinhoodPaymentRuntime.ts`, `createRobinhoodPaymentRuntime(cfg: AppConfig)`.
- `apps/api/src/circlePaymentRuntime.ts`, `createCirclePaymentRuntime(cfg: AppConfig)`.
- `apps/web/src/networks.ts`, `WEB_NETWORKS`, `switchWalletNetwork` and balance/funding helpers.
- `apps/web/src/wallet.ts`, `createWalletPaidFetch` and reviewed challenge validation.
