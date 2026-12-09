import { type Log, encodeAbiParameters, keccak256, parseAbi, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { ReactiveEventsClient } from "../src/client.ts";
import { TESTNET } from "../src/chain.ts";
import { STAGE_STATE, stageStateName } from "../src/events.ts";

const REGISTRY = "0xe061688ea455d9b13801f7b52b99407d9514ad62" as const;
const ABI = parseAbi([
  "event ExecutionReceipt(bytes32 indexed agreementId, uint32 indexed stageId, bytes32 indexed eventId, uint8 action, bytes32 evidenceHash, uint64 actionSequence, uint64 timestamp)",
]);

/** A stubbed public client: the point is to prove the envelope decodes, not to hit RPC in tests. */
function clientWith(logs: Log[], view: Record<string, unknown> = {}) {
  const pub = {
    getLogs: async () => logs,
    readContract: async ({ functionName }: { functionName: string }) => {
      if (!(functionName in view)) throw new Error(`unstubbed read: ${functionName}`);
      return view[functionName];
    },
  } as never;
  return new ReactiveEventsClient({ network: TESTNET, registry: REGISTRY, publicClient: pub });
}

const agreementId = `0x${"ab".repeat(32)}` as const;
const eventId = `0x${"cd".repeat(32)}` as const;

function receiptLog(overrides: { stageId?: number; action?: number; sequence?: bigint } = {}): Log {
  return {
    address: REGISTRY,
    data: encodeAbiParameters(
      [{ type: "uint8" }, { type: "bytes32" }, { type: "uint64" }, { type: "uint64" }],
      [overrides.action ?? 1, `0x${"ee".repeat(32)}`, overrides.sequence ?? 2n, 1_800_000_000n],
    ),
    topics: [
      keccak256(
        toHex(
          "ExecutionReceipt(bytes32,uint32,bytes32,uint8,bytes32,uint64,uint64)",
        ),
      ),
      agreementId,
      toHex(overrides.stageId ?? 0, { size: 32 }),
      eventId,
    ],
    blockNumber: 76_385_500n,
    logIndex: 3,
    transactionHash: `0x${"ff".repeat(32)}`,
    transactionIndex: 0,
    blockHash: `0x${"00".repeat(32)}`,
    removed: false,
  } as unknown as Log;
}

describe("execution receipts", () => {
  it("decodes a receipt log into the envelope consumers read", async () => {
    const client = clientWith([receiptLog()]);
    const receipts = await client.readReceipts({ agreementId });
    expect(receipts).toHaveLength(1);
    const receipt = receipts[0]!;
    expect(receipt.eventId).toBe(eventId);
    expect(receipt.agreementId).toBe(agreementId);
    expect(receipt.action).toBe(1);
    expect(receipt.actionSequence).toBe(2);
    expect(receipt.timestamp).toBe(1_800_000_000);
    expect(receipt.txHash).toBe(`0x${"ff".repeat(32)}`);
    expect(ABI).toBeDefined();
  });

  it("keeps stage state names aligned with the registry enum", () => {
    expect(stageStateName(1)).toBe("LOCKED");
    expect(stageStateName(STAGE_STATE.SUBMITTED)).toBe("SUBMITTED");
    expect(stageStateName(5)).toBe("REJECTED");
    expect(stageStateName(99)).toBe("NONE");
  });

  it("reads agreement and stage state from the registry views", async () => {
    const client = clientWith([], {
      agreements: [
        `0x${"0a".repeat(20)}`,
        `0x${"0b".repeat(20)}`,
        `0x${"0c".repeat(20)}`,
        `0x${"dd".repeat(32)}`,
        1,
        2,
        53,
        1_800_000_000,
        1_700_000_000,
        1,
        true,
      ],
      stages: [2, 100_000n, `0x${"ee".repeat(32)}`, 1_800_000_000, 1_700_000_100],
    });
    const agreement = await client.readAgreement(agreementId);
    expect(agreement?.stageCount).toBe(2);
    expect(agreement?.policyVersion).toBe(1);
    const stage = await client.readStage(agreementId, 0);
    expect(stage?.state).toBe(STAGE_STATE.OPEN);
    expect(stage?.amount).toBe(100_000n);
  });
});
