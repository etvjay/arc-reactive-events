import { type Abi, keccak256, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { gasWithMargin, prepareWrite } from "../src/writer.ts";

const REGISTRY = "0xe061688ea455d9b13801f7b52b99407d9514ad62" as const;
const PAYEE = "0x0163A6CaBf8a1Cff60c1bEfBD2b23A193399b6D5" as const;
const ABI = [
  {
    type: "function",
    name: "openStage",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agreementId", type: "bytes32" },
      { name: "stageId", type: "uint32" },
    ],
    outputs: [],
  },
] as const satisfies Abi;

/** Stub that records what was estimated, so the test can assert the sender was passed through. */
function stubClient(estimate = 30_000n) {
  const calls: Array<Record<string, unknown>> = [];
  return {
    calls,
    client: {
      estimateGas: async (args: Record<string, unknown>) => {
        calls.push(args);
        return estimate;
      },
    } as never,
  };
}

describe("write path", () => {
  it("always populates gas, so no fill step can drop the sender", async () => {
    const { client, calls } = stubClient(31_126n);
    const prepared = await prepareWrite(client, PAYEE, {
      to: REGISTRY,
      abi: ABI,
      functionName: "openStage",
      args: [keccak256(toHex("agreement")), 0],
    });

    expect(typeof prepared.gas).toBe("bigint");
    expect(prepared.gas).toBeGreaterThan(31_126n);
    // The estimate is made against the real sender, not address(0): this is the whole point.
    expect(calls[0]?.account).toBe(PAYEE);
    expect(calls[0]?.to).toBe(REGISTRY);
    expect(String(calls[0]?.data).startsWith("0x")).toBe(true);
  });

  it("keeps a margin on top of the estimate", () => {
    expect(gasWithMargin(100_000n)).toBe(140_000n);
    expect(() => gasWithMargin(0n)).toThrow(/zero/);
  });
});
