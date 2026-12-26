# Browser recovery and network checks

The browser tests run the built AttestDNS UI in installed Chrome against a local HTTP API and isolated in-memory journal. Fixtures simulate source observations, Primus, settlement, balances and funding. Ephemeral wallets sign locally. This test suite uses fixture balances and carries no live payment credentials.

The separate [public browser acceptance](evidence/browser-base-x402.json) records the actual deployed Primus/Base/CDP workflow and funded swap. Its wallet held ETH. The zero-ETH balance case below is a fixture test, distinct from that live evidence.

| Scenario | Required behavior |
| --- | --- |
| Zero-ETH purchase and wallet rejection | With zero ETH and sufficient USDC, a declined signature creates no proof/settlement. Approval creates one receipt. Export, reload, private history, mobile width and account isolation work. No buyer transaction is requested. |
| Website report | A Bybit HTTP 403 is reported after confirmed settlement. JSON evidence downloads and the same report reopens from history without paying again. |
| Cancellation | A job waiting to start settlement can be cancelled. The cancelled state survives reload. The test confirms zero source checks and zero settlements. |
| Network change | Switching away from Base invalidates the payment review and preserves the source draft. Returning to Base requires a fresh review, with no automatic payment signature. |
| Low balance and funding | Funding preserves the reviewed source. A submitted swap does not make the wallet ready while its confirmed USDC balance is insufficient. A confirmed balance enables the original reviewed payment. |
| Lost paid HTTP response | The server accepts a purchase but the browser loses its response. The page reads the original job using its existing recovery capability. Reload and Resume retain that job; there is one signature, one proof and one settlement. |

```mermaid
sequenceDiagram
    participant UI as AttestDNS browser
    participant API as AttestDNS API
    participant Journal as Durable journal
    UI->>API: Reviewed request and payment authorization
    API->>Journal: Persist original job and authorization identity
    API--xUI: Accepted response is lost
    UI->>API: GET original job with existing recovery capability
    API->>Journal: Read original job
    Journal-->>UI: Actual job stage
    Note over UI,API: No new quote or payment signature
    UI->>API: Poll / resume original job
    API-->>UI: Original receipt after one settlement
```

Run from the product checkout with Node.js 22:

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm run build:web
npm run test:browser
```

By default, the test suite starts and closes its own local Vite preview of `web-dist`. No separately running application server is required. `ATTESTDNS_TEST_WEB_ORIGIN` can explicitly select an existing development server. `ATTESTDNS_TEST_CHROME` can select an installed Chrome binary; common Windows and Linux paths are also detected. The test command does not download a browser.

The existing credential-free CI builds the browser bundle before running this suite. Hosted runners supply Chrome. API tests continue to cover settlement-response loss, ownership, authorization expiry and concurrent retries independently.

Authenticated source-login and agent-connector cases remain associated with milestones 6 and 7. They are not represented by these public-source fixtures.
