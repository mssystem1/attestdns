# Headless public proof service

Milestone 4 uses the same pinned Primus Core SDK 0.3.9 WASM/ProxyTLS mode as PULSE's `apps/api/src/setupVerificationWorker.ts:scoreProof`. AttestDNS adds its approved source gate, actual HTTP-stream checks, process cancellation, job/request context and independent verifier policy around that established flow. No new contract, SDK mode, relay or external runtime is introduced.

## Server integration

`src/server/publicProofEngine.ts` exports:

```ts
createPublicProofEngine(options: {
  credentials: PrimusCredentials;
  verifiers: readonly VerifierConfiguration[];
  sourcePolicy?: SourcePolicy;
  // Optional server-owned test/runtime dependencies and execution limits.
}): {
  execute(request: VerifyRequest, execution: PublicProofExecution): Promise<VerifiedPublicProof>;
}
```

`PublicProofExecution` contains `jobId`, `expectedRequestHash`, optional server-verified owner, cancellation signal and `onStage(stage, signal): void | Promise<void>`. The caller supplies the hash from the reviewed request/quote and atomically claims the durable job/payment attempt before starting proof work. Job leasing and payment settlement are milestone 9 responsibilities. Neither a request-body recipient nor a claimed identity in arbitrary headers becomes the verified owner.

The returned immutable value contains the original signed proof, checked claims, independent verification result, job/request binding, bounded response metadata, source-check observations and execution timestamps. It contains no raw response body, unrelated source fields or provider credentials. Payment orchestration persists this verified result before attempting settlement.

This milestone's reusable service supports public GET reveal, string equality and decimal-threshold claims. Authenticated source flows retain their qualification milestones. The default HTTP application continues to advertise no live paid rail until payment and durable execution are integrated; there is no unauthenticated free-proof route.

## Execution and checks

```mermaid
sequenceDiagram
    participant Job as API job/payment coordinator
    participant Service as Public proof service
    participant Worker as Bounded Node child
    participant DNS as Filtering DNS provider
    participant Primus as Standard Primus SDK
    participant Base as Existing Base verifier
    Job->>Service: Claimed job, reviewed request hash, request
    Service->>DNS: Validate canonical public destination
    Service->>Worker: Approved inputs and scoped Primus credentials via IPC
    Worker->>Primus: Initialize WASM/ProxyTLS
    Worker->>Service: Request fresh source approval after SDK initialization
    Service->>DNS: Revalidate with the same server policy
    Service-->>Worker: Approved immutable source inputs
    Worker->>Primus: Prepared request, selectors and job/hash context
    Primus-->>Worker: Actual HTTP stream and original proof
    Worker->>Worker: HTTP guard, schema and SDK signature
    Worker-->>Service: Bounded proof and policy observations
    Service->>Worker: Terminate; wait for process exit
    Service->>Service: Source, recipient, selectors, disclosure, context and lifetime
    Service->>Service: Verify original SDK signature independently
    Service->>Base: Verify original proof with eth_call
    Base-->>Service: Acceptance and block number
    Service-->>Job: Immutable verified result
    Note over Job: Save proof before settlement; never infer settlement from proof success
```

Source/request binding is checked before a worker starts and again after SDK initialization. A changed source-policy hash rejects the job. The parent rechecks the exact original signed source/method, qualified empty-header/body representation, selectors, recipient, context and freshness. It checks disclosure before sending the proof to the configured RPC. A worker's own `sdkSignatureValid` flag cannot substitute for parent signature verification.

Only the qualified Base verifier is used by this initial service. A configured Arbitrum/X Layer address is not implicitly enabled. `verifyThroughPrimusContract(configuration, proof, signal?)` validates each RPC's chain and deployed code, uses `eth_call`, and propagates cancellation to actual pending HTTP work. RPC failure is distinct from an actual verifier revert.

The SDK's empty signed header field is preserved. Prepared JSON/identity headers are supplied to the SDK and included in the service's request hash. DNS results and HTTP guard metadata are observations by AttestDNS, separate from the source fields signed by Primus. The owner-approved boundary in [TRANSPORT.md](TRANSPORT.md) applies.

## Lifetimes and capacity

Source preparation retains milestone 3's limits. The service additionally holds execution slots across preparation, the whole SDK process and independent verification: two jobs globally, one per canonical origin and one per verified owner when supplied. These limits are configurable at server construction and maps contain active work only. Distributed job/authorization claims remain milestone 9 work.

The SDK timeout is 90 seconds, the child deadline is 125 seconds, and the overall service deadline is 180 seconds. The guard retains the configured byte/framing/JSON bounds. Cancellation, failed progress persistence and response-policy failures stop the child. Normal completion waits for actual process exit. An unconfirmed stop is an error, never proof success. Cleanup attempts are bounded rather than allowing a hanging SDK close call to hold the request indefinitely.

Progress callbacks are awaited in order. A rejected or stalled asynchronous update cannot produce a successful service result. The callback receives a cancellation signal so the job coordinator can stop its own pending persistence work.

The child receives only operating-system support variables; it does not inherit wallet keys, CDP credentials, Redis credentials, proxy settings or `NODE_OPTIONS`. Only the scoped Primus app ID/secret enter the child over private IPC. Vendor stdout/stderr are ignored. IPC stage/error codes, message count and result sizes are bounded; unexpected data never becomes a user-facing diagnostic. The packaged worker file is a server construction option and is unavailable in the public HTTP request schema.

## Reproducible qualification

```sh
npm run qualify:public
```

This operator command runs the reusable service with a fixed public JSONPlaceholder record, two reveal claims and a public fixture recipient. It uses the local/server Primus credentials, may consume one project quota unit, and submits no buyer payment or wallet transaction. It requires the exact expected fixture values, parent SDK signature verification, existing Base verifier acceptance and an actual modified-data verifier revert.

The [reviewed original service proof](evidence/primus-public-service.json) passed at Base block `73353414`. Execution took 40,242 ms. Its checked stream was HTTP 200 JSON, 1,024 wire bytes and 83 body bytes. Actual credential values were checked absent before publishing it. The original `qualify:primus` command remains the earlier operator qualification for predicate/cipher fixtures while selective-disclosure integration continues in milestone 5.

Tests use the real saved signature for positive parent verification, controlled SDK adapters for source/stream failures, actual Node child processes for cancellation/deadline/IPC/progress tests, and a real local RPC listener to verify cancellation closes network work without fallback. These fixture checks are distinct from the live standard-SDK proof above.
