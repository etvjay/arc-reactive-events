/**
 * Read-only client: the protocol's surface for anything that is not a wallet.
 *
 * It answers the four questions a consumer of this protocol actually has:
 *   1. what does the registry hold for this agreement (policy, stages, escrow)?
 *   2. what receipts exist, in order, and what do they prove?
 *   3. what exactly must the verifier sign for the next attestation?
 *   4. is this attestation signature valid for that payload?
 */
import {
  type Abi,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
  createPublicClient,
  decodeEventLog,
  encodeFunctionData,
  hashTypedData,
  http,
  keccak256,
  recoverTypedDataAddress,
  toHex,
} from "viem";
import { REACTIVE_EVENT_REGISTRY_ABI } from "./abi.ts";
import { type NetworkConfig, eip712Domain } from "./chain.ts";
import { ATTESTATION_TYPES, type AttestationPayload, attestationTypedData } from "./eip712.ts";
import {
  type AgreementRegisteredEvent,
  type EvidenceSubmittedEvent,
  type ExecutionReceipt,
  type RegistryAgreement,
  type RegistryStage,
  type StageOpenedEvent,
  type WithdrawalEvent,
} from "./events.ts";

export interface ClientOptions {
  network: NetworkConfig;
  registry: Address;
  /** Any viem-compatible transport; defaults to the network's RPC. */
  publicClient?: PublicClient;
  fromBlock?: bigint;
}

const ABI = REACTIVE_EVENT_REGISTRY_ABI as unknown as Abi;

export class ReactiveEventsClient {
  readonly network: NetworkConfig;
  readonly registry: Address;
  readonly pub: PublicClient;

  constructor(options: ClientOptions) {
    this.network = options.network;
    this.registry = options.registry;
    this.pub =
      options.publicClient ??
      (createPublicClient({
        chain: {
          id: options.network.chainId,
          name: options.network.name,
          nativeCurrency: options.network.nativeCurrency,
          rpcUrls: { default: { http: [options.network.rpcUrl] } },
        },
        transport: http(options.network.rpcUrl),
      }) as PublicClient);
  }

  /* ------------------------------ agreement state ------------------------------ */

  async readAgreement(agreementId: Hex): Promise<RegistryAgreement | null> {
    const raw = (await this.pub.readContract({
      address: this.registry,
      abi: ABI,
      functionName: "agreements",
      args: [agreementId],
    })) as readonly unknown[];
    const payer = raw[0] as Address;
    if (payer === "0x0000000000000000000000000000000000000000") return null;
    return {
      payer,
      payee: raw[1] as Address,
      verifier: raw[2] as Address,
      policyHash: raw[3] as Hex,
      policyVersion: Number(raw[4]),
      stageCount: Number(raw[5]),
      termEpochs: Number(raw[6]),
      agreementEnd: Number(raw[7]),
      createdAt: Number(raw[8]),
      flags: Number(raw[9]),
      active: Boolean(raw[10]),
    };
  }

  async readStage(agreementId: Hex, milestoneId: number): Promise<RegistryStage | null> {
    const raw = (await this.pub.readContract({
      address: this.registry,
      abi: ABI,
      functionName: "stages",
      args: [agreementId, milestoneId],
    })) as readonly unknown[];
    const state = Number(raw[0]);
    if (state === 0) return null;
    return {
      state,
      amount: raw[1] as bigint,
      evidenceHash: raw[2] as Hex,
      evidenceExpiresAt: Number(raw[3]),
      submittedAt: Number(raw[4]),
    };
  }

  nextSequence(agreementId: Hex): Promise<bigint> {
    return this.pub.readContract({
      address: this.registry,
      abi: ABI,
      functionName: "nextSequence",
      args: [agreementId],
    }) as Promise<bigint>;
  }

  pendingWithdrawals(payee: Address): Promise<bigint> {
    return this.pub.readContract({
      address: this.registry,
      abi: ABI,
      functionName: "pendingWithdrawals",
      args: [payee],
    }) as Promise<bigint>;
  }

  async eventUsed(eventId: Hex): Promise<boolean> {
    return (await this.pub.readContract({
      address: this.registry,
      abi: ABI,
      functionName: "eventUsed",
      args: [eventId],
    })) as boolean;
  }

  /* ------------------------------ receipts ------------------------------ */

  /** Receipts decode straight from logs: no indexer sits between the chain and the reader. */
  async readReceipts(options: { agreementId?: Hex; fromBlock?: bigint; toBlock?: bigint } = {}): Promise<
    ExecutionReceipt[]
  > {
    const logs = await this.logs({
      fromBlock: options.fromBlock ?? 0n,
      toBlock: options.toBlock ?? "latest",
      ...(options.agreementId
        ? {
            topics: [
              keccak256(toHex("ExecutionReceipt(bytes32,uint32,bytes32,uint8,bytes32,uint64,uint64)")),
              options.agreementId,
            ],
          }
        : {}),
    });
    const receipts: ExecutionReceipt[] = [];
    for (const log of logs) {
      const decoded = this.decode(log);
      if (!decoded || decoded.eventName !== "ExecutionReceipt") continue;
      const args = decoded.args as unknown as {
        agreementId: Hex;
        stageId: number;
        eventId: Hex;
        action: number;
        evidenceHash: Hex;
        actionSequence: bigint;
        timestamp: bigint;
      };
      receipts.push({
        eventId: args.eventId,
        agreementId: args.agreementId,
        milestoneId: Number(args.stageId),
        action: Number(args.action),
        evidenceHash: args.evidenceHash,
        actionSequence: Number(args.actionSequence),
        timestamp: Number(args.timestamp),
        blockNumber: Number(log.blockNumber),
        logIndex: Number(log.logIndex),
        txHash: log.transactionHash as Hex,
      });
    }
    return receipts.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  }

  async readAgreementRegistered(agreementId: Hex): Promise<AgreementRegisteredEvent | null> {
    const logs = await this.logs({
      fromBlock: 0n,
      toBlock: "latest",
      topics: [
        keccak256(
          toHex(
            "AgreementRegistered(bytes32,address,address,address,bytes32,uint32,uint32,uint32,uint64,uint8,uint256)",
          ),
        ),
        agreementId,
      ],
    });
    const first = logs[0];
    if (!first) return null;
    const decoded = this.decode(first);
    if (!decoded) return null;
    const a = decoded.args as unknown as Record<string, unknown>;
    return {
      agreementId,
      payer: a.payer as Hex,
      payee: a.payee as Hex,
      verifier: a.verifier as Hex,
      policyHash: a.policyHash as Hex,
      policyVersion: Number(a.policyVersion),
      stageCount: Number(a.stageCount),
      termEpochs: Number(a.termEpochs),
      agreementEnd: Number(a.agreementEnd),
      flags: Number(a.flags),
      totalEscrow: a.totalEscrow as bigint,
      blockNumber: Number(first.blockNumber),
      txHash: first.transactionHash as Hex,
    };
  }

  async readEvidence(agreementId: Hex, milestoneId: number): Promise<EvidenceSubmittedEvent | null> {
    const logs = await this.logs({
      fromBlock: 0n,
      toBlock: "latest",
      topics: [keccak256(toHex("EvidenceSubmitted(bytes32,uint32,bytes32,uint64,uint64)")), agreementId],
    });
    const matching = logs.filter((log) => Number((log.topics[2] ?? "0x0") as string) === milestoneId);
    const last = matching.at(-1);
    if (!last) return null;
    const decoded = this.decode(last);
    if (!decoded) return null;
    const a = decoded.args as unknown as Record<string, unknown>;
    return {
      agreementId,
      milestoneId,
      evidenceHash: a.evidenceHash as Hex,
      evidenceExpiresAt: Number(a.evidenceExpiresAt),
      actionSequence: Number(a.actionSequence),
      blockNumber: Number(last.blockNumber),
      txHash: last.transactionHash as Hex,
    };
  }

  async readStageOpened(agreementId: Hex, milestoneId: number): Promise<StageOpenedEvent | null> {
    const logs = await this.logs({
      fromBlock: 0n,
      toBlock: "latest",
      topics: [keccak256(toHex("StageOpened(bytes32,uint32)")), agreementId],
    });
    const match = logs.find((log) => Number((log.topics[2] ?? "0x0") as string) === milestoneId);
    if (!match) return null;
    return {
      agreementId,
      milestoneId,
      blockNumber: Number(match.blockNumber),
      txHash: match.transactionHash as Hex,
    };
  }

  async readWithdrawals(to: Address): Promise<WithdrawalEvent[]> {
    const logs = await this.logs({
      fromBlock: 0n,
      toBlock: "latest",
      topics: [keccak256(toHex("Withdrawal(address,uint256)")), toHex(to, { size: 32 })],
    });
    return logs.flatMap((log) => {
      const decoded = this.decode(log);
      if (!decoded || decoded.eventName !== "Withdrawal") return [];
      const a = decoded.args as unknown as { to: Address; amount: bigint };
      return [
        {
          to: a.to,
          amount: a.amount,
          blockNumber: Number(log.blockNumber),
          txHash: log.transactionHash as Hex,
        },
      ];
    });
  }

  /* ------------------------------ attestation ------------------------------ */

  /** Everything the verifier must sign, read from chain so it cannot drift from the policy. */
  async buildAttestation(input: {
    agreementId: Hex;
    milestoneId: number;
    action: number;
    evidenceHash?: Hex;
    /** Seconds from now; the registry rejects a signature past its deadline. */
    deadlineSeconds?: number;
  }): Promise<AttestationPayload> {
    const agreement = await this.readAgreement(input.agreementId);
    if (!agreement) throw new Error(`no agreement ${input.agreementId}`);
    const stage = await this.readStage(input.agreementId, input.milestoneId);
    if (!stage) throw new Error(`no stage ${input.milestoneId} on ${input.agreementId}`);
    const evidenceHash = input.evidenceHash ?? stage.evidenceHash;
    const actionSequence = await this.nextSequence(input.agreementId);
    const eventId = keccak256(
      toHex(`${input.agreementId}:${input.milestoneId}:${input.action}:${actionSequence}:${Date.now()}`),
    );
    return {
      eventId,
      agreementId: input.agreementId,
      milestoneId: input.milestoneId,
      action: input.action,
      evidenceHash,
      policyHash: agreement.policyHash,
      policyVersion: agreement.policyVersion,
      actionSequence,
      deadline: BigInt(Math.floor(Date.now() / 1000) + (input.deadlineSeconds ?? 3_600)),
    };
  }

  attestationTypedData(payload: AttestationPayload) {
    return attestationTypedData(payload, this.registry, this.network.chainId);
  }

  attestationDigest(payload: AttestationPayload): Hex {
    return hashTypedData(this.attestationTypedData(payload));
  }

  /** Who signed this attestation, recovered from the payload alone. */
  async recoverAttestationSigner(payload: AttestationPayload, signature: Hex): Promise<Address> {
    return recoverTypedDataAddress({
      ...this.attestationTypedData(payload),
      signature,
    } as never) as Promise<Address>;
  }

  /** The contract's own check, mirrored: a declared verifier and a recovered signer must agree. */
  async verifyAttestation(payload: AttestationPayload, signature: Hex, expectedSigner: Address): Promise<boolean> {
    const recovered = await this.recoverAttestationSigner(payload, signature);
    return recovered.toLowerCase() === expectedSigner.toLowerCase();
  }

  /* ------------------------------ call builders ------------------------------ */

  /** Registration call data, so an app can send it from any wallet or Safe. */
  encodeRegisterAgreement(input: {
    agreementId: Hex;
    payee: Address;
    verifier: Address;
    policy: {
      policyHash: Hex;
      policyVersion: number;
      termEpochs: number;
      agreementEnd: number | bigint;
      flags: number;
      amounts: bigint[];
    };
  }): { to: Address; data: Hex } {
    return {
      to: this.registry,
      data: encodeFunctionData({
        abi: ABI,
        functionName: "registerAgreement",
        args: [
          input.agreementId,
          input.payee,
          input.verifier,
          {
            ...input.policy,
            agreementEnd: BigInt(input.policy.agreementEnd),
          },
        ],
      }),
    };
  }

  domain() {
    return eip712Domain(this.registry, this.network.chainId);
  }

  /** Raw log query: the ABI is decoded here rather than through viem's typed event helpers. */
  private logs(params: Record<string, unknown>): Promise<Log[]> {
    const getLogs = this.pub.getLogs as unknown as (args: Record<string, unknown>) => Promise<Log[]>;
    return getLogs({ address: this.registry, ...params });
  }

  private decode(log: Log) {
    try {
      return decodeEventLog({ abi: ABI, data: log.data, topics: log.topics });
    } catch {
      return null;
    }
  }
}

export const attestingTypes = ATTESTATION_TYPES;
