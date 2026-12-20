# Configuration ownership and milestones

## Implemented configuration

AttestDNS currently loads `PRIMUS_APP_ID_ATTESTDNS`, `PRIMUS_APP_SECRET_ATTESTDNS`, `ATTESTDNS_HOST`, `ATTESTDNS_PORT` and the verifier/RPC allowlist in `src/server/verifierConfig.ts`. The loader reads the product environment and, within the PULSE workspace, the workspace `.env`. Process values take precedence. Credentials remain server-side. `npm run check:env` reports only presence and format.

`ATTESTDNS_VERIFIER_NETWORKS` selects Base, Arbitrum or X Layer candidates. `ATTESTDNS_BASE_VERIFIER_ADDRESS`, `ATTESTDNS_ARBITRUM_VERIFIER_ADDRESS` and `ATTESTDNS_XLAYER_VERIFIER_ADDRESS` default to the published Primus enterprise deployments. Existing `BASE_RPC_URL`, `BASE_RPC_FALLBACK_URL`, `ARBITRUM_RPC_URL`, `ARBITRUM_RPC_FALLBACK_URL`, `X_LAYER_RPC` and `X_LAYER_RPC_FALLBACK` are loaded for these read calls. `npm run check:verifiers` independently checks a candidate's chain ID and deployed code. Successful real proof verification remains a separate milestone requirement.

The current product catalog advertises no live payment network. Supplying a facilitator key or an RPC variable alone must never enable charging. Source transport, the payment adapter and durable recovery must qualify before a paid rail appears in the catalog.

## Payment and RPC responsibility

Milestone 2 owns the documented configuration contract. Milestone 8 implements the Base x402 adapter, its startup validation and capability checks. Milestone 9 implements durable settlement recovery. Milestones 19–22 add each remaining rail's actual payment and recovery acceptance. Milestone 13 connects the PULSE network selector and Wallet & funding drawer.

The following names are found in PULSE's actual configuration and runtimes. Verifier RPCs listed above are already loaded. Facilitator, payment and persistence fields remain reuse references until their adapter milestones implement them. Commented payment examples in `.env.example` make that status explicit.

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

AttestDNS owns its fee, recipient, enabled-rail policy, quote lifetime, service origin, persistence namespace and retention. Milestone 8 will define and implement explicit product settings for these. Shared facilitator credentials may be reused through the PULSE integration boundary. Do not assume another PULSE route's price or recipient override is valid for an oracle quote.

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
- `packages/payments/src/okxMiddleware.ts`, `createOkxPaymentMiddleware(cfg: AppConfig)`.
- `apps/api/src/robinhoodPaymentRuntime.ts`, `createRobinhoodPaymentRuntime(cfg: AppConfig)`.
- `apps/api/src/circlePaymentRuntime.ts`, `createCirclePaymentRuntime(cfg: AppConfig)`.
- `apps/web/src/networks.ts`, `WEB_NETWORKS`, `switchWalletNetwork` and balance/funding helpers.
- `apps/web/src/wallet.ts`, `createWalletPaidFetch` and reviewed challenge validation.
