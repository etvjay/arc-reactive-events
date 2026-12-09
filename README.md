# arc-reactive-events

Reusable primitives for **event-settled escrow on Arc**: a registry that holds USDC against a policy,
and an EIP-712 attestation that turns a verifier's off-chain judgement into an on-chain receipt.
Any application that pays for *work whose completion someone has to confirm* can fork this: milestones,
invoices, SLAs, recurring retainers, insurance payouts, bounty payouts.

It is not a payment app. It is the missing layer between "this happened" and "pay for it".

```
payer ──register(policy, amounts)──▶ ReactiveEventRegistry ──escrow──▶ USDC
                                          ▲
payee ──openStage / submitEvidence(commitment)──┘
verifier ──attest(signature)──────────────────────▶ ExecutionReceipt event = the receipt
```

## What primitives you get

| Primitive | Where | What it is |
| --- | --- | --- |
| **Registry + escrow state machine** | `contracts/src/ReactiveEventRegistry.sol` | One generic contract for every agreement shape. The *policy* (stage count, per-stage amounts, release-on-approval vs record-only) is registration data, not code. |
| **Event envelope** | `packages/core/src/events.ts` | `ExecutionReceipt` is the settlement record: agreement, stage, event id, verdict, evidence commitment, and a monotonic per-agreement sequence. Decoded from logs, so no indexer has to be trusted. |
| **Policy commitment** | `contracts/src/ReactiveEventRegistry.sol`, `packages/core/src/eip712.ts` | `policyHash` + `policyVersion` bind an agreement to an off-chain policy definition; the attestation carries them, so a signature can never settle against a different policy than the one registered. |
| **Attestation type** | `packages/core/src/eip712.ts` | `EventAttestation` (9 fields) and `AgreementTerms` (10 fields) as exact EIP-712 type strings and viem-ready typed data, with `buildAttestation`, `attestationDigest` and `verifyAttestation` on the client. |
| **Read client** | `packages/core/src/client.ts` | viem client for agreement/stage state, receipts, evidence, withdrawals, next sequence, pending withdrawals and call encoding — no backend required. |
| **Deploy script** | `scripts/deploy.ts` | Parameterised by network (`arc-testnet` 5042002, `arc-mainnet` 5042), dry-run by default, mainnet broadcast gated behind `--confirm-mainnet`, with the verification plan printed before any spend. |

## What this adds that arc-commerce and arc-p2p-payments do not

Those are applications: their contract encodes *their* payment flow (a cart, a transfer). This is a
primitive that a different application can adopt without forking its business logic:

- **Policy as data.** `arc-commerce` bakes its checkout rules into its contract; here `registerAgreement`
  takes `policyHash`, `policyVersion`, `stageCount`, per-stage `amounts` and a `flags` word, so a
  one-shot invoice, a two-stage milestone deal and an evidence-only SLA run on the *same* deployed
  bytecode with no redeploy and no per-product contract.
- **A settlement record that is itself an event.** Because `ExecutionReceipt` carries the evidence
  commitment, the verdict and a per-agreement sequence, any downstream system (an indexer, a
  bookkeeping pipeline, another chain's bridge) can consume settlement without trusting the operator.
  Payments in `arc-p2p-payments` end at a balance change; here the change is accompanied by the proof
  that justified it.
- **Replay and malleability defences in the type, not the caller.** Sequence numbers are read from
  chain, deadlines are signed, event ids are single-use (`eventUsed`), and high-`s`/`v∉{27,28}`
  signatures are rejected — the 38-test suite covers each of those paths.
- **Composable verification.** The verifier does not need to be an oracle contract or a trusted server:
  the attestation is a plain EIP-712 signature, so it can come from a wallet, a multi-sig, an enclave,
  or a zk proof system that signs the same struct.

## Quickstart (fork and run)

```bash
git clone <this repo> arc-reactive-events && cd arc-reactive-events
pnpm install
cd contracts && forge test          # 38 tests, no network
cd .. && pnpm check                 # contracts + fmt + typecheck + unit tests + build

# Run the worked example against Arc testnet (read-only dry run):
PAYER_KEY=0x... PAYEE_KEY=0x... VERIFIER_KEY=0x... pnpm example
# Re-run with --send and funded keys to put it on chain:
PAYER_KEY=0x... PAYEE_KEY=0x... VERIFIER_KEY=0x... pnpm example --send
```

`examples/register-and-attest.ts` is the whole protocol in one file: sign the terms, register, open a
stage, commit evidence, build + sign + verify the attestation, send it, read the receipt back.

## Deploy

```bash
cd contracts && forge build && cd ..
DEPLOYER_KEY=0x... node --experimental-transform-types scripts/deploy.ts --network arc-testnet --dry-run
DEPLOYER_KEY=0x... node --experimental-transform-types scripts/deploy.ts --network arc-mainnet --dry-run
```

The dry run prints the deployer, its balance, the bytecode size, the gas estimate, the worst-case fee
at the network price and the exact verification plan (Sourcify `exact_match`, explorer `is_verified`,
then re-reading `ATTESTATION_TYPEHASH` and `domainSeparator()` from the deployment). `--send` is the only
path that spends money, and on mainnet it also requires `--confirm-mainnet`.

Live testnet deployment (chain 5042002): `0xe061688ea455d9b13801f7b52b99407d9514ad62`, source-verified,
domain separator `0xe7384632236095ecfe1b0a25254ece8c3ae069960faf00d7defd3d882a4f31f5`.

## Surface

- `ReactiveEventRegistry`: `registerAgreement`, `openStage`, `submitEvidence`, `attest`, `withdraw`,
  `nextSequence`, `pendingWithdrawals`, `eventUsed`, `agreements`, `stages`, `domainSeparator`.
- Errors that mean something to a caller: `BadState`, `BadPolicy`, `StaleAttestation`, `ReusedEvent`,
  `BadSequence`, `BadSignature`, `NotVerifier`, `NotPayee`, `Overflow`.
- Events: `AgreementRegistered`, `StageOpened`, `EvidenceSubmitted`, `ExecutionReceipt`, `Withdrawal`.

## Gotchas

Signing locally means you populate the transaction: Arc's `eth_fillTransaction` simulates without the
caller, so a fill-based path sees `msg.sender == address(0)` and the registry reverts `NotPayee()`
(`0x56cab67b`) before anything is signed. `packages/core/src/writer.ts` always sends an explicit gas, and
`test/writer.test.ts` asserts it. Symptom, full explanation and the custom-error selector table:
[docs/gotchas.md](docs/gotchas.md).

## Design notes

- **The deployed bytecode is normative.** The EIP-712 type strings in `packages/core/src/eip712.ts` are
  copied from the contract's own constants and asserted by tests against the live deployment's
  typehash and domain separator.
- **Evidence stays off-chain, its commitment stays on-chain.** The registry never sees the bytes; it
  sees `keccak256(manifest)`. Whether those bytes are encrypted, where they live, and who may decrypt
  them is the application's choice — the protocol only requires that the commitment matches at
  verification time.
- **Money moves only through the state machine.** A rejection never releases escrow, an approval only
  releases when the policy's `FLAG_RELEASE_ON_APPROVAL` is set, and the payee pulls funds with
  `withdraw` (pull-over-push, so a reverting transfer cannot brick settlement).

## Layout

```
contracts/                 Foundry project: registry, mocks, 38 tests
packages/core/             the published TypeScript client and types (viem)
examples/                  register-and-attest.ts, runnable end to end
scripts/deploy.ts          network-parameterised deploy with dry run and verification plan
docs/showcase.md           the problem, the three primitives, a sequence diagram, quickstart
```
