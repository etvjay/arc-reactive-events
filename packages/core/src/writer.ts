/**
 * Write path. One rule: every state-changing call goes out with an explicit `gas`.
 *
 * Arc's `eth_fillTransaction` simulates the call *without* the caller, so the registry sees
 * `msg.sender == address(0)` and reverts `NotPayee()` / `NotVerifier()` before anything is signed. A
 * client that lets the node fill the transaction therefore fails on exactly the calls it most needs to
 * make. Estimating against the real sender and sending `gas` skips the fill entirely.
 * See docs/gotchas.md.
 */
import {
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
  encodeFunctionData,
} from "viem";

export interface WriteCall {
  to: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
  value?: bigint;
}

/** 20% over the estimate plus a flat floor: Arc's gas is cheap, a failed demo is not. */
export function gasWithMargin(estimate: bigint): bigint {
  if (estimate <= 0n) throw new Error("gas estimate was zero");
  return estimate + estimate / 5n + 20_000n;
}

/** The request a wallet signs: always carries `gas`, so no fill step can rewrite the sender. */
export async function prepareWrite(
  publicClient: PublicClient,
  account: Account | Address,
  call: WriteCall,
): Promise<{ to: Address; data: Hex; value: bigint; gas: bigint }> {
  const data = encodeFunctionData({ abi: call.abi, functionName: call.functionName, args: call.args });
  const value = call.value ?? 0n;
  const estimate = await publicClient.estimateGas({ account, to: call.to, data, value });
  return { to: call.to, data, value, gas: gasWithMargin(estimate) };
}

export async function sendWrite(
  publicClient: PublicClient,
  wallet: WalletClient,
  account: Account | Address,
  call: WriteCall,
): Promise<{ hash: Hex; gas: bigint }> {
  const prepared = await prepareWrite(publicClient, account, call);
  const hash = await wallet.sendTransaction({
    account: account as Account,
    chain: wallet.chain as Chain,
    to: prepared.to,
    data: prepared.data,
    value: prepared.value,
    gas: prepared.gas,
  });
  return { hash, gas: prepared.gas };
}
