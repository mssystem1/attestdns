# Primus contracts and publication

## Required verification primitive

The enterprise Core SDK produces a Primus attestation. Primus's deployed verifier can validate that artifact. PULSE already defines the matching interface in `packages/contracts/contracts/IPrimusZKTLS.sol`.

```solidity
function verifyAttestation(Attestation calldata attestation) external view;
```

Preserve the artifact's signed fields, including the SDK spelling `reponseResolve`. Its recipient, request URL/headers/method/body, selectors, data, conditions, timestamp and additionParams participate in verification. A valid signature must be followed by application checks for source, claims, recipient, context and freshness.

The [official Primus deployment list](https://docs.primuslabs.xyz/enterprise/onchain-interaction/overview/) identifies Base, Arbitrum and X Layer enterprise verifier deployments. Milestone 4 qualifies a public test artifact against a deployed verifier. Milestone 18 qualifies each advertised verifier chain and proof format. Verify the chain ID, deployed code and successful proof call before listing support. Arc, Robinhood and Solana verifier compatibility cannot be inferred from payment support.

## No new contract required for core receipts

Proof generation uses the server-side enterprise SDK. It does not require the buyer to submit a Base task transaction. x402 authorization and facilitator settlement are a separate payment flow using the relevant payment protocol and token contracts.

The browser and agent can receive an original signed receipt without deploying an AttestDNS contract. Private connected-wallet history belongs in durable, wallet-authorized storage. A history contract would publicly disclose metadata and would not supply private cross-device history.

An RPC `eth_call` to an existing verifier requires no buyer transaction or on-chain gas payment. The RPC operator receives the call parameters. Use public test evidence for qualification and a trusted RPC or an explicit disclosure decision for private proof checks. A read call does not publish calldata on the chain.

## Optional consumer and sponsored publication

An escrow, minting application or other on-chain consumer needs its own contract that calls the Primus verifier and enforces its business policy. It must check the expected domain/request, selected record and condition, recipient, context, age and single-use/replay key. Primus signature verification alone cannot authorize an arbitrary business action.

A product registry is useful only when public on-chain indexing or a consumer-specific publication flow is required. Milestone 18 owns that implementation. If needed, use a dedicated publisher/relayer that pays transaction gas, persist submission identity before broadcasting, and reconcile uncertain transactions. Publication requires an explicit user disclosure choice because transaction calldata is public.

The existing ThesisStamp registry and worker provide ABI, source/context checking and publisher-recovery patterns. `PulseSetupVerificationRegistryV1` is specific to ThesisStamp and its user-originated registration. Reusing the oracle pattern does not mean registering AttestDNS purchases through that contract unchanged.

```mermaid
flowchart LR
    Source[HTTPS source] --> SDK[Primus enterprise zkTLS]
    SDK --> Proof[Original attestation]
    Proof --> Private[Private wallet receipt/history]
    Proof --> Read[Existing verifier via eth_call]
    Proof --> Consumer[Consumer contract]
    Consumer --> Verifier[Existing Primus verifier]
    Proof --> Opt[Optional explicit publication]
    Opt --> Relayer[Sponsored publisher]
    Relayer --> Registry[Consumer-specific registry]
```
