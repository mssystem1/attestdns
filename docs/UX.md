# AttestDNS experience specification

AttestDNS turns a requested fact from an HTTPS endpoint into a Primus attestation purchased through PULSE x402. The starting point is a URL or registered template and a claim. The Primus Points recording is a reference for SDK interaction, source-site login and completion.

## Page structure

Desktop has a PULSE header with product name, active network, Wallet & funding and Attestation history. The main form occupies the left column. A review panel on the right shows the exact source, requested disclosure and price once available. On a narrow screen, the same sections appear in form order with one primary action in each state. No wallet is needed to read the form or inspect the public template catalog.

```text
PULSE / AttestDNS                    Network    Wallet & funding    History

Create an attestation                Review your request
[ HTTPS endpoint | Template ]        Source host and exact request
                                    Fields or conditions to disclose
HTTPS URL [____________________]     Recipient and payment network
Method    [GET v]                    Published fee and payment asset
                                    [Review payment]
Claims
Name      [______________]
Field     [$.status_______]
Prove     [equals v] [____]
[Add claim]

[Review request]
```

Controls use PULSE's existing type, spacing, theme preference, wallet identity and network names. Product text explains the requested source, disclosure and cost. SDK configuration appears in expandable receipt details and developer documentation.

## URL and template entry

The source choice is explicit. HTTPS endpoint accepts a public URL and bounded claim rules. GET is the public default. A registered source can offer read-only POST with a defined input form. Template mode shows source, supported claim fields, any login requirement and the information the proof will reveal. A template ID alone grants no access to another account.

Each claim has a unique output name, a supported field selector and one operation. Reveal shows the selected field. Equals proves a string comparison. At least proves a decimal threshold in a stated unit. Rules receive client feedback for syntax and server feedback for actual SDK/source capability. False predicates, missing data and unsupported operators have distinct states. Regex appears only when the template and attested parser support it.

Review request validates and creates immutable terms. Editing source, fields, conditions, recipient or relevant policy expires the previous quote. Payment network can be selected from currently offered rails. Exact atomic amounts remain authoritative in the contract while the UI displays the human-readable amount and asset.

## Wallet & funding

Use the existing PULSE `SwapPanel`. The disconnected drawer offers the current wallet choices. After connection, keep the drawer open and load native gas and payment balances for the selected RPC. Header access reopens it. A low balance emphasizes the exact quoted shortfall.

| Network | Funding presentation |
| --- | --- |
| Base | ETH and native USDC balances, CDP native-USDC quote and wallet review |
| Arbitrum | ETH and native USDC balances, CDP native-USDC quote and wallet review |
| X Layer | OKB and USDT0 balances, existing OKX DEX funding |
| Robinhood | ETH and USDG balances, existing USDG funding flow |
| Arc | Wallet USDC and Gateway USDC tabs, existing Gateway deposit controls |

Funding refreshes after the transaction confirms. Continue to verification returns to the preserved claim and refreshes expired terms. Each funding transaction has an explicit wallet action. Payment signing starts only after the user reviews the proof fee. A failed balance read shows unavailable and disables payment readiness. Network/account changes clear old balances and quotes, cancel obsolete reads and load the new context.

## Quote and payment review

The review identifies source hostname, exact request, field/predicate, selected recipient, x402 asset, network and fee. It identifies public disclosure before starting a source-login flow. The primary button is Pay and verify, or Connect wallet when disconnected. Base native-USDC payment uses a typed authorization. Show the wallet signature request and facilitator settlement as their actual stages. Show swaps/deposits separately when funding is needed.

## Progress

```mermaid
flowchart TD
    Draft[Source and claim] --> Review[Review source, disclosure and fee]
    Review --> Wallet[PULSE wallet and funding]
    Wallet --> Authorization[Approve payment authorization]
    Authorization --> Public[Headless source proof]
    Authorization --> Login[Continue on authenticated source]
    Login --> Browser[Browser Primus proof]
    Public --> Verify[Check signed proof]
    Browser --> Verify
    Verify --> Persist[Save verified proof]
    Persist --> Settle[Settle payment]
    Settle --> Receipt[Open receipt and wallet history]
```

The screen displays the latest backend stage and elapsed time. Use indeterminate waiting with honest stage labels. A source-login button opens only its registered HTTPS destination. The original page stays available with job status. Closing a provider page exposes Resume source verification. Reload restores the job through its recovery capability or the wallet session.

Before settlement, cancellation stops pending work where supported and records the terminal state. An in-flight settlement remains under reconciliation and preserves its authorization. Retry on a recoverable job reuses that job. A terminal failure offers Edit request or Verify again with explicit fresh terms.

## Receipt and history

The result shows the signed source, selected claims, proof timestamp, recipient, verification result and payment status. Inspect proof expands the original SDK artifact. Download JSON exports that artifact with its versioned receipt envelope. A verifier check names its network and contract. Public publication requires disclosure review and an identified supported registry flow.

Attestation history is attached to the connected wallet. A wallet access signature authorizes private cross-device reads. The list includes pending and completed jobs and filters by source, status and payment network. Use cursor pagination. Each row opens its receipt. Resume continues an existing job. Verify again copies inputs into a new draft, displays current terms and creates a new purchase only on confirmation.

Account change and disconnect clear the previous list, selected receipt and wallet access session from view. The API enforces ownership independently of the page. Device-local recovery references are scoped to wallet and job; source credentials stay out of storage.

## Failures and accessibility

| Situation | User-facing behavior |
| --- | --- |
| Malformed URL or unsupported claim | Field feedback and explanation before payment signing |
| Blocked destination or invalid TLS | Source validation error with editable input |
| Source suspended | Explain availability and preserve the draft |
| Login required, expired or cancelled | Offer the registered login/resume flow |
| Wallet signature declined | Return to payment review with the same draft |
| Source timeout, oversized reply or missing field | Show the relevant stage and permitted recovery |
| Proof/recipient/context mismatch | End job with verification failure |
| Settlement response lost | Keep receipt in reconciling state and poll the same attempt |
| History session expired | Request a new read-access signature |
| Source or stats unavailable | Display unavailable with Retry, preserving known timestamps |

Use semantic labels, inline errors connected to their controls, keyboard-operable dialogs, focus trapping and restoration, `aria-live` stage updates and reduced-motion settings. Layouts must work at 360 px and desktop widths without horizontal form scrolling. Receipt JSON may scroll within its own labelled region.

## UI acceptance journeys

1. Submit a public HTTPS endpoint and a reveal claim, review terms, pay, inspect and download the proof, and reopen it through wallet history.
2. Select an authenticated template, review its disclosure, approve payment authorization, sign in at the source, return and inspect the verified claim.
3. Connect from Wallet & funding, switch RPC, obtain a funding quote, confirm the funding transaction and return to the preserved claim with refreshed balances.
4. Decline payment, cancel source login, refresh mid-proof and recover a lost-settlement response without a duplicate charge.
5. Change accounts while balances/history are loading and verify that only the current wallet's state is visible and accessible.
6. Complete the flows with keyboard navigation and a narrow viewport, including the drawer, errors and receipt download.
