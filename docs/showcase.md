# arc-reactive-events — the primitive layer for event-settled escrow on Arc

## The problem

Money that pays for work has two halves: the money, and the evidence that the work happened. Arc gives
you the first half — USDC, cheap finality, CCTP in from other chains. It does not give you the second.

So every team rebuilding "pay for delivered work" writes the same four things by hand: an escrow, a set
of stage states, a signature scheme that a verifier uses to bless a delivery, and an event log that a
back office can reconcile. They get it slightly wrong in the same places — a replayed signature, a
policy that can drift after the fact, an escrow release with no proof attached — and none of it is
reusable by the next team.

This repository is those four things, extracted, hardened and documented, so the next team forks it
instead of writing it.

## The three primitives

**1. The event envelope.** Every settlement is one `ExecutionReceipt` log carrying the agreement id, the
stage, the event id, the verdict, the evidence commitment and a monotonic per-agreement `actionSequence`.
It is decoded from chain by `readReceipts()` and needs no indexer, no database and no operator's word.
An accounting system can consume it directly; a bridge can relay it; a dispute can be settled by
replaying it.

**2. The policy commitment.** An agreement is registered with `policyHash`, `policyVersion`, `termEpochs`,
`agreementEnd`, a `flags` word (release-on-approval or record-only) and one `amounts[]` entry per stage.
The policy is *data*: a two-stage milestone deal, a one-shot invoice and an evidence-only SLA are the same
bytecode. The attestation carries `policyHash` and `policyVersion`, so a verifier's signature can never
settle against terms other than the ones the payer funded.

**3. The attestation.** A verifier's decision is a plain EIP-712 `EventAttestation` signature over
`(eventId, agreementId, milestoneId, action, evidenceHash, policyHash, policyVersion, actionSequence,
deadline)`. Because it is a signature and not a transaction role, the verifier can be a wallet, a
multi-sig, a service enclave or anything else that can produce it. Replay is impossible twice over: the
event id is single-use on-chain and the sequence must be the registry's current `nextSequence`.

## How a delivery settles

```mermaid
sequenceDiagram
    autonumber
    participant Payer
    participant Payee
    participant Registry as ReactiveEventRegistry (Arc)
    participant Store as Evidence store (Walrus / any object store)
    participant Verifier

    Payer->>Payer: sign AgreementTerms (EIP-712)
    Payer->>Registry: approve(USDC) + registerAgreement(policy, amounts)
    Registry-->>Payee: AgreementRegistered (escrow locked, stages LOCKED)

    Payee->>Registry: openStage(agreementId, stage)
    Payee->>Store: upload evidence bytes
    Store-->>Payee: blob id + manifest
    Payee->>Registry: submitEvidence(agreementId, stage, keccak256(manifest), expiry)
    Registry-->>Verifier: EvidenceSubmitted (evidenceHash committed)

    Verifier->>Store: fetch evidence by blob id
    Verifier->>Verifier: evaluate policy → action (1 approve / 2 reject)
    Verifier->>Registry: nextSequence + buildAttestation → sign EventAttestation
    Verifier->>Registry: attest(struct, signature)
    Registry->>Registry: recover signer == verifier, sequence + policy match, eventId unused
    Registry-->>Payee: ExecutionReceipt (verdict + commitment + sequence)
    alt approve and policy releases
        Payee->>Registry: withdraw()
    else reject
        Registry-->>Payer: escrow stays locked, rejection is on-chain
    end
```

What that buys you: the payer cannot release funds without a verifier signature; the verifier cannot
settle against different terms than were funded; the payee cannot be paid twice for one event; and any
observer can reconstruct the entire history from logs alone.

## Fork and run

```bash
git clone <this repo> arc-reactive-events && cd arc-reactive-events
pnpm install
cd contracts && forge test && cd ..      # 38 contract tests, no network needed

# The worked example: terms → register → open → evidence → attest → receipt
PAYER_KEY=0x... PAYEE_KEY=0x... VERIFIER_KEY=0x... pnpm example
PAYER_KEY=0x... PAYEE_KEY=0x... VERIFIER_KEY=0x... pnpm example --send   # spends testnet USDC
```

Three files are all a builder needs to read: `examples/register-and-attest.ts` for the flow,
`packages/core/src/client.ts` for the read surface, and
`contracts/src/ReactiveEventRegistry.sol` for the rules. `docs/` explains the choices; the tests are the
specification.

Deploying your own copy is one command per network, dry-run first:

```bash
DEPLOYER_KEY=0x... node --experimental-transform-types scripts/deploy.ts --network arc-testnet --dry-run
DEPLOYER_KEY=0x... node --experimental-transform-types scripts/deploy.ts --network arc-mainnet --dry-run
```

## Why this belongs in a showcase of reusable Arc infrastructure

- **It is infrastructure, not an app.** The payout app is one consumer; an invoice tool, an SLA monitor,
  a grant distributor and an insurance desk are others, and none of them need to change the contract.
- **It is verifiable end to end.** Typehashes and the domain separator are asserted against a live
  deployment, the contract is source-verified, and the receipt is a chain log rather than an API response.
- **It is already exercised.** The reference deployment on Arc testnet
  (`0xe061688ea455d9b13801f7b52b99407d9514ad62`) has run registration, stage opening, evidence
  submission, approval, rejection and withdrawal, with each transaction signed by the party that owns
  the decision and by no one else.
