# Implementation evidence

## Milestones 1 and 2

Date — 20 December 2026.

Product — AttestDNS by PULSE x402.

Source — `apps/attestdns` in the PULSE workspace, exported through the allowlisted script into the separate private product repository.

| Check | Result |
| --- | --- |
| Desktop/mobile and recovery UX | Specified in `docs/UX.md` |
| Milestone count | Exactly 24 top-level numbered milestones |
| `npm run typecheck` | Passed |
| `npm test` | Passed, 7 tests |
| `npm run build` | Passed |
| HTTP health/catalog/OpenAPI | Covered through a live local HTTP listener |
| Request/claim errors | Covered before engine invocation |
| Sensitive malformed JSON body | Excluded from HTTP error response |
| Initial catalog | Exposes zero live payment rails and unavailable dynamic proof execution |
| CI on separate repository | Awaiting first push |
| Live Primus proof/payment | Scheduled in their numbered qualification milestones |

Node.js — 22.18.0. Dependencies are pinned in `package.json` and `package-lock.json`. Installation used `npm ci --ignore-scripts` semantics to select WASM qualification instead of running the native addon installer.
