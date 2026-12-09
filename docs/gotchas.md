# Arc gotchas

Things that cost real time on Arc, written down so they cost you none.

## `eth_fillTransaction` drops `from`, so locally-signed calls simulate as `address(0)`

**Symptom.** A transaction signed in the browser with the payee's own key never reached the chain. The UI
showed an undecoded custom error; the same call from a script, same key, same arguments, succeeded.

**The exact RPC error.** viem's `prepareTransactionRequest` fills the transaction first, and Arc's node
answered:

```json
{"code":3,"message":"execution reverted","data":"0x56cab67b"}
```

**The selector.** `0x56cab67b` is `NotPayee()` in `ReactiveEventRegistry`. The registry only lets the
payee open a stage; the fill path simulates without the caller, so the contract sees
`msg.sender == address(0)` and reverts before a signature exists.

**Explanation.** On Arc, `eth_fillTransaction` is not a harmless "figure out gas for me" step: it runs
the call as `address(0)`. Any registry function gated on `msg.sender` — `openStage`, `submitEvidence`,
`withdraw` (`NotPayee()`), `attest` (`NotVerifier()`), `registerAgreement` (payer balance) — will revert
during the fill even though the real transaction would succeed.

**Fix.** Pass an explicit `gas` so the client skips the fill. Estimate against the real sender:

```ts
const data = encodeFunctionData({ abi, functionName, args });
const estimate = await publicClient.estimateGas({ account, to, data });
const gas = estimate + estimate / 5n + 20_000n;
await wallet.sendTransaction({ account, to, data, gas });
```

This repository's writer does exactly that (`packages/core/src/writer.ts`), and
`packages/core/test/writer.test.ts` asserts that every state-changing request carries an explicit `gas`,
so the lesson is enforced rather than remembered.

**Second-order symptom.** Arc sometimes returns the selector in the revert *string* as well, so a decoder
that reads only `error.data` prints nonsense like `Execution reverted with reason: Vʶ{` — that string is
just the four bytes of `0x56cab67b` rendered as characters. Read `error.data` first; keep this table for
the rest:

| Selector | Error | Meaning |
| --- | --- | --- |
| `0x8523b62a` | `BadState()` | the stage is not in the state this call requires (already open, not submitted, settled) |
| `0x56cab67b` | `NotPayee()` | the caller is not the agreement's payee |
| `0x24663556` | `NotVerifier()` | the caller is not the agreement's verifier |
| `0x953c25a0` | `BadPolicy()` | the registration policy is malformed (stage count, amounts, term) |
| `0x1f2a2005` | `ZeroAmount()` | an amount in the policy is zero |
| `0x30cd7471` | `NotOwner()` | only the owner may call this |

**Confirming a revert without guessing.** Replay the call from the intended sender:

```bash
cast call <registry> "openStage(bytes32,uint32)" <agreementId> 0 \
  --from <payee> --rpc-url https://rpc.testnet.arc.io
```

If the replay reverts `BadState()` instead, the caller is fine and the stage is simply in the wrong
state — that is a different bug with the same look in a UI.
