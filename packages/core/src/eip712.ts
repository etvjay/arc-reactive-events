/**
 * The two EIP-712 preimages this protocol defines. These strings are hashed verbatim by the registry
 * (ATTESTATION_TYPEHASH and AGREEMENT_TERMS_TYPEHASH are contract constants), so never reorder or
 * reformat them: a single character changes the typehash and every signature becomes invalid.
 */
import { eip712Domain } from "./chain.ts";

export const ATTESTATION_TYPE_STRING =
  "EventAttestation(bytes32 eventId,bytes32 agreementId,uint32 milestoneId,uint8 action,bytes32 evidenceHash,bytes32 policyHash,uint32 policyVersion,uint64 actionSequence,uint64 deadline)";

export const AGREEMENT_TERMS_TYPE_STRING =
  "AgreementTerms(string title,bytes32 agreementId,address payer,address payee,address verifier,bytes32 policyHash,uint32 policyVersion,uint32 stageCount,bytes32 amountsHash,uint64 agreementEnd)";

export const ATTESTATION_TYPES = {
  EventAttestation: [
    { name: "eventId", type: "bytes32" },
    { name: "agreementId", type: "bytes32" },
    { name: "milestoneId", type: "uint32" },
    { name: "action", type: "uint8" },
    { name: "evidenceHash", type: "bytes32" },
    { name: "policyHash", type: "bytes32" },
    { name: "policyVersion", type: "uint32" },
    { name: "actionSequence", type: "uint64" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export const AGREEMENT_TERMS_TYPES = {
  AgreementTerms: [
    { name: "title", type: "string" },
    { name: "agreementId", type: "bytes32" },
    { name: "payer", type: "address" },
    { name: "payee", type: "address" },
    { name: "verifier", type: "address" },
    { name: "policyHash", type: "bytes32" },
    { name: "policyVersion", type: "uint32" },
    { name: "stageCount", type: "uint32" },
    { name: "amountsHash", type: "bytes32" },
    { name: "agreementEnd", type: "uint64" },
  ],
} as const;

export interface AttestationPayload {
  eventId: `0x${string}`;
  agreementId: `0x${string}`;
  milestoneId: number;
  /** 1 = approve, 2 = reject. A rejection carries the same evidence commitment and sequence. */
  action: number;
  evidenceHash: `0x${string}`;
  policyHash: `0x${string}`;
  policyVersion: number;
  /** Monotonic per agreement, read from the registry: `nextSequence(agreementId)`. */
  actionSequence: bigint;
  deadline: bigint;
}

export interface AgreementTermsPayload {
  title: string;
  agreementId: `0x${string}`;
  payer: `0x${string}`;
  payee: `0x${string}`;
  verifier: `0x${string}`;
  policyHash: `0x${string}`;
  policyVersion: number;
  stageCount: number;
  amountsHash: `0x${string}`;
  agreementEnd: bigint;
}

export function attestationTypedData(payload: AttestationPayload, verifyingContract: `0x${string}`, chainId: number) {
  return {
    domain: eip712Domain(verifyingContract, chainId),
    types: ATTESTATION_TYPES,
    primaryType: "EventAttestation" as const,
    message: payload,
  };
}

export function agreementTermsTypedData(
  payload: AgreementTermsPayload,
  verifyingContract: `0x${string}`,
  chainId: number,
) {
  return {
    domain: eip712Domain(verifyingContract, chainId),
    types: AGREEMENT_TERMS_TYPES,
    primaryType: "AgreementTerms" as const,
    message: payload,
  };
}

/** keccak256 of the canonical stage amounts, the commitment the terms signature binds. */
export const ACTION = { APPROVE: 1, REJECT: 2 } as const;
/** Policy.flags bit 0: an approval releases the stage amount instead of only recording it. */
export const FLAG_RELEASE_ON_APPROVAL = 1;
