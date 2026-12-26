# AttestDNS report experience

AttestDNS sells a report backed by evidence from an HTTPS source. The browser and agent both use the same Base x402 purchase and wallet-owned history.

## Choose the report

| Choice | What the buyer supplies | What the report records |
| --- | --- | --- |
| Website connection | A public website or API address | Host, observation time, validated HTTPS certificate, DNSSEC status, response code and redirect host when present |
| GitHub service status | `https://www.githubstatus.com/api/v2/status.json` | The public status message at the observation time, with the original Primus proof when verified |
| OKX server time | `https://www.okx.com/api/v5/public/time` | The reported server time in UTC, with the original Primus proof when verified |
| PULSE sample data | `https://www.ai-pulse.tech/attestdns/example-data.json` | The public demo service status, with the original Primus proof when verified |

The buyer starts with a bare domain or full HTTPS address. The form offers a connection report for that address. Each supported API address also offers the data report listed above. Editing the address clears the quote and report selection. Data selectors are part of the agent API and the signed proof evidence.

A website can serve a human-readable page, send a redirect, or decline access. A connection report records that response and the identity evidence available from the same connection. An HTTP 403 from the Bybit API is an access outcome from AttestDNS’s environment. A successful HTTPS handshake validates the requested host according to its certificate and trust chain.

## Pay and run

```mermaid
flowchart TD
    Choice[Choose what to verify] --> Quote[Validate request and show Base USDC price]
    Quote --> Wallet[Approve payment authorization]
    Wallet --> Settlement[Confirm USDC settlement on Base]
    Settlement --> Website[Check DNS, TLS and HTTP]
    Settlement --> Data[Read API data with Primus]
    Website --> Report[Save report and evidence in wallet history]
    Data --> Report
    Report --> Export[Open, download or reopen the report]
```

The source policy rejects unsafe destinations before a quote. For data reports the server checks input compatibility before returning the price. Paid execution begins after confirmed settlement. A redirect, refusal or unavailable proof becomes a report outcome. The review describes those outcomes before the buyer signs.

Wallet & funding uses the existing PULSE drawer. It displays Base ETH and native USDC balances and offers a separately reviewed funding swap. The review preserves the selected report while balances refresh. Chain and wallet changes invalidate the quote.

## Recover and share

After payment the page shows the actual confirmation and verification stages. Resume and reload use the existing payment authorization and job. If payment confirmation is uncertain, the server checks the original Base transaction and authorization events.

Every settled job yields a readable report and structured evidence. The report includes the source, check time, findings and Base payment reference. Website evidence includes the certificate fingerprint when observed. A successful data report also lets the buyer download the original proof. A failed check records its outcome and confirmed payment.

History uses a wallet-signed access message, with rows labeled by source, report kind and status. Older attempts that stopped before payment have an attempt detail view. The paying wallet can reopen its reports across devices. A wallet change clears the previous wallet’s report and history access.

Keyboard navigation supports the named report choices, price review, funding drawer, progress and downloads. On narrow screens the form and review stack in reading order. Review focuses the quote, and a saved or stopped job focuses its result.
