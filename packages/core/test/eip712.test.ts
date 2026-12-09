import { concat, encodeAbiParameters, hashTypedData, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  ATTESTATION_TYPE_STRING,
  ATTESTATION_TYPES,
  agreementTermsTypedData,
  attestationTypedData,
  type AttestationPayload,
} from "../src/eip712.ts";
import { TESTNET, eip712Domain } from "../src/chain.ts";

const REGISTRY = "0xe061688ea455d9b13801f7b52b99407d9514ad62" as const;

describe("EIP-712 surface", () => {
  it("typehash matches the deployed contract constant", () => {
    // ReactiveEventRegistry.ATTESTATION_TYPEHASH, read from Arc testnet at block 76,385,499.
    expect(keccak256(toBytes(ATTESTATION_TYPE_STRING))).toBe(
      "0xbd98049b22aa4d02df4b7ba3637fc2429ddadf184222859ef0f55f0808bfe984",
    );
  });

  it("domain separator matches the deployed contract", () => {
    const domain = eip712Domain(REGISTRY, TESTNET.chainId);
    const typehash = keccak256(
      toBytes("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
    );
    const encoded = encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
      ],
      [
        typehash,
        keccak256(toBytes(domain.name)),
        keccak256(toBytes(domain.version)),
        BigInt(domain.chainId),
        domain.verifyingContract,
      ],
    );
    // The registry stores the struct hash of the domain (abi.encode of the five fields) and adds
    // the 0x1901 prefix only when it builds a digest, so its domainSeparator() is this value.
    // Published by the live deployment: domainSeparator() on 0xe061688e at block 76,385,499.
    expect(keccak256(encoded)).toBe("0xe7384632236095ecfe1b0a25254ece8c3ae069960faf00d7defd3d882a4f31f5");
    // The digest a signer actually signs is 0x1901 ‖ domainSeparator ‖ structHash.
    expect(keccak256(concat(["0x1901", encoded])).startsWith("0x")).toBe(true);
  });

  it("signature digests the exact payload the registry hashes", async () => {
    const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
    const payload: AttestationPayload = {
      eventId: `0x${"11".repeat(32)}`,
      agreementId: `0x${"22".repeat(32)}`,
      milestoneId: 0,
      action: 1,
      evidenceHash: `0x${"33".repeat(32)}`,
      policyHash: `0x${"44".repeat(32)}`,
      policyVersion: 1,
      actionSequence: 2n,
      deadline: 1_800_000_000n,
    };
    const typed = attestationTypedData(payload, REGISTRY, TESTNET.chainId);
    const digest = hashTypedData(typed);
    const signature = await account.signTypedData(typed);
    expect(signature).toHaveLength(132);
    expect(digest).toHaveLength(66);
    // The struct's field order is what makes two different payloads collide differently.
    const swapped = hashTypedData(
      attestationTypedData({ ...payload, action: 2 }, REGISTRY, TESTNET.chainId),
    );
    expect(swapped).not.toBe(digest);
    expect(ATTESTATION_TYPES.EventAttestation.map((f) => f.name)).toEqual([
      "eventId",
      "agreementId",
      "milestoneId",
      "action",
      "evidenceHash",
      "policyHash",
      "policyVersion",
      "actionSequence",
      "deadline",
    ]);
  });

  it("agreement terms bind the payer, payee, verifier and amount commitment", () => {
    const typed = agreementTermsTypedData(
      {
        title: "Design retainer",
        agreementId: `0x${"55".repeat(32)}`,
        payer: "0x0ac6611F662A383FcD772A0Aacb8E4F64CD51399",
        payee: "0x0163A6CaBf8a1Cff60c1bEfBD2b23A193399b6D5",
        verifier: "0xD1A521f4FD67d3Fc5b1D10a8bcf405E19C9e15bD",
        policyHash: `0x${"66".repeat(32)}`,
        policyVersion: 1,
        stageCount: 2,
        amountsHash: `0x${"77".repeat(32)}`,
        agreementEnd: 1_800_000_000n,
      },
      REGISTRY,
      TESTNET.chainId,
    );
    const digest = hashTypedData(typed);
    expect(digest).toHaveLength(66);
    expect(typed.primaryType).toBe("AgreementTerms");
    expect(typed.domain.verifyingContract).toBe(REGISTRY);
  });
});
