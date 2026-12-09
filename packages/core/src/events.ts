/**
 * The event envelope. Every settlement is one `ExecutionReceipt` log, and that log *is* the
 * receipt: it carries the agreement, the stage, the event id, the verdict, the evidence commitment
 * and a per-agreement sequence, so a reader never has to trust an indexer's word for what happened.
 */
export interface ExecutionReceipt {
  eventId: `0x${string}`;
  agreementId: `0x${string}`;
  milestoneId: number;
  /** 1 = approve, 2 = reject. */
  action: number;
  evidenceHash: `0x${string}`;
  /** Monotonic per agreement, so an attestation can never be replayed out of order. */
  actionSequence: number;
  timestamp: number;
  blockNumber: number;
  logIndex: number;
  txHash: `0x${string}`;
}

export interface AgreementRegisteredEvent {
  agreementId: `0x${string}`;
  payer: `0x${string}`;
  payee: `0x${string}`;
  verifier: `0x${string}`;
  policyHash: `0x${string}`;
  policyVersion: number;
  stageCount: number;
  termEpochs: number;
  agreementEnd: number;
  flags: number;
  totalEscrow: bigint;
  blockNumber: number;
  txHash: `0x${string}`;
}

export interface EvidenceSubmittedEvent {
  agreementId: `0x${string}`;
  milestoneId: number;
  evidenceHash: `0x${string}`;
  evidenceExpiresAt: number;
  actionSequence: number;
  blockNumber: number;
  txHash: `0x${string}`;
}

export interface StageOpenedEvent {
  agreementId: `0x${string}`;
  milestoneId: number;
  blockNumber: number;
  txHash: `0x${string}`;
}

export interface WithdrawalEvent {
  to: `0x${string}`;
  amount: bigint;
  blockNumber: number;
  txHash: `0x${string}`;
}

/** Stage state as the registry's enum orders it. */
export const STAGE_STATE = {
  NONE: 0,
  LOCKED: 1,
  OPEN: 2,
  SUBMITTED: 3,
  SETTLED: 4,
  REJECTED: 5,
} as const;

export type StageStateName =
  | "NONE"
  | "LOCKED"
  | "OPEN"
  | "SUBMITTED"
  | "SETTLED"
  | "REJECTED";

export const stageStateName = (code: number): StageStateName => {
  const found = (Object.keys(STAGE_STATE) as StageStateName[]).find(
    (key) => STAGE_STATE[key] === code,
  );
  return found ?? "NONE";
};

export interface RegistryAgreement {
  payer: `0x${string}`;
  payee: `0x${string}`;
  verifier: `0x${string}`;
  policyHash: `0x${string}`;
  policyVersion: number;
  stageCount: number;
  termEpochs: number;
  agreementEnd: number;
  createdAt: number;
  flags: number;
  active: boolean;
}

export interface RegistryStage {
  state: number;
  amount: bigint;
  evidenceHash: `0x${string}`;
  evidenceExpiresAt: number;
  submittedAt: number;
}
