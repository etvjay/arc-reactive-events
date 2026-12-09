/**
 * Worked example, runnable against Arc testnet or a local anvil with the registry deployed:
 * register an agreement, open a stage, submit evidence, attest, and read the receipt back.
 *
 *   pnpm example                        # Arc testnet, read-only dry run (no transactions)
 *   PAYER_KEY=0x... VERIFIER_KEY=0x... pnpm example --send
 *
 * The whole point of the protocol is visible here: each transaction is signed by the party whose
 * decision it is, and the attestation is verified against the payload before it is sent.
 */
import {
  type Address,
  type Hex,
  createPublicClient,
  createWalletClient,
  hashTypedData,
  http,
  keccak256,
  parseUnits,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  ACTION,
  FLAG_RELEASE_ON_APPROVAL,
  NETWORKS,
  REACTIVE_EVENT_REGISTRY_ABI,
  REGISTRY_ADDRESSES,
  ReactiveEventsClient,
  agreementTermsTypedData,
  attestationTypedData,
} from "../packages/core/src/index.ts";

const send = process.argv.includes("--send");
const network = NETWORKS[(process.env.NETWORK ?? "arc-testnet") as keyof typeof NETWORKS] ?? NETWORKS["arc-testnet"];
const registry = (process.env.REGISTRY ?? REGISTRY_ADDRESSES[network.name]) as Address | undefined;
if (!registry) {
  console.error(
    `No registry for ${network.name}. Deploy one first: pnpm deploy:dry-run --network ${network.name}, then set REGISTRY=<address>.`,
  );
  process.exit(1);
}

const client = new ReactiveEventsClient({ network, registry });
const account = (key: string | undefined, label: string) => {
  if (!key) throw new Error(`set ${label} (a funded Arc key)`);
  return privateKeyToAccount(key as Hex);
};

const payer = account(process.env.PAYER_KEY, "PAYER_KEY");
const payee = account(process.env.PAYEE_KEY ?? process.env.PAYER_KEY, "PAYEE_KEY");
const verifier = account(process.env.VERIFIER_KEY, "VERIFIER_KEY");

const walletFor = (signer: ReturnType<typeof privateKeyToAccount>) =>
  createWalletClient({
    account: signer,
    chain: {
      id: network.chainId,
      name: network.name,
      nativeCurrency: network.nativeCurrency,
      rpcUrls: { default: { http: [network.rpcUrl] } },
    },
    transport: http(network.rpcUrl),
  });

const pub = createPublicClient({
  chain: {
    id: network.chainId,
    name: network.name,
    nativeCurrency: network.nativeCurrency,
    rpcUrls: { default: { http: [network.rpcUrl] } },
  },
  transport: http(network.rpcUrl),
});

/* 1. Policy is data. Two stages, 0.10 USDC each, release on approval. */
const agreementId = keccak256(toHex(`example:${Date.now()}`));
const amounts = [parseUnits("0.1", 6), parseUnits("0.1", 6)];
const policy = {
  policyHash: keccak256(toHex("example-policy:v1")),
  policyVersion: 1,
  termEpochs: 40,
  agreementEnd: Math.floor(Date.now() / 1000) + 10 * 86_400,
  flags: FLAG_RELEASE_ON_APPROVAL,
  amounts,
};

/* 2. The parties sign the same terms off-chain; that signature is the consent record. */
const terms = agreementTermsTypedData(
  {
    title: "Example: two-stage delivery",
    agreementId,
    payer: payer.address,
    payee: payee.address,
    verifier: verifier.address,
    policyHash: policy.policyHash,
    policyVersion: policy.policyVersion,
    stageCount: amounts.length,
    amountsHash: keccak256(toHex(amounts.map(String).join(","))),
    agreementEnd: BigInt(policy.agreementEnd),
  },
  registry,
  network.chainId,
);
const termsDigest = hashTypedData(terms);
const termsSignature = await payer.signTypedData(terms);

console.log(
  JSON.stringify(
    {
      network: network.name,
      registry,
      agreementId,
      payer: payer.address,
      payee: payee.address,
      verifier: verifier.address,
      termsDigest,
      termsSignature: `${termsSignature.slice(0, 18)}…`,
    },
    null,
    2,
  ),
);

if (!send) {
  console.log("\nDry run. Re-run with --send and funded keys to put this on chain.");
  process.exit(0);
}

/* 3. Register: the payer's own transaction. The registry escrows sum(amounts). */
const payerWallet = walletFor(payer);
const approveHash = await payerWallet.writeContract({
  address: network.usdc,
  abi: [
    {
      type: "function",
      name: "approve",
      stateMutability: "nonpayable",
      inputs: [
        { name: "spender", type: "address" },
        { name: "amount", type: "uint256" },
      ],
      outputs: [{ type: "bool" }],
    },
  ] as const,
  functionName: "approve",
  args: [registry, amounts.reduce((sum, a) => sum + a, 0n)],
});
await pub.waitForTransactionReceipt({ hash: approveHash });

const registerHash = await payerWallet.writeContract({
  address: registry,
  abi: REACTIVE_EVENT_REGISTRY_ABI,
  functionName: "registerAgreement",
  args: [agreementId, payee.address, verifier.address, { ...policy, agreementEnd: BigInt(policy.agreementEnd) }],
});
await pub.waitForTransactionReceipt({ hash: registerHash });
console.log(JSON.stringify({ step: "registered", approveHash, registerHash }));

/* 4. Payee opens stage 0. */
const payeeWallet = walletFor(payee);
const openHash = await payeeWallet.writeContract({
  address: registry,
  abi: REACTIVE_EVENT_REGISTRY_ABI,
  functionName: "openStage",
  args: [agreementId, 0],
});
await pub.waitForTransactionReceipt({ hash: openHash });

/* 5. Payee commits the evidence commitment (the bytes themselves live on Walrus). */
const evidenceHash = keccak256(toHex(JSON.stringify({ deliverables: ["wireframes"], metrics: { testsPassing: 12 } })));
const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 40 * 86_400);
const evidenceHashTx = await payeeWallet.writeContract({
  address: registry,
  abi: REACTIVE_EVENT_REGISTRY_ABI,
  functionName: "submitEvidence",
  args: [agreementId, 0, evidenceHash, expiresAt],
});
await pub.waitForTransactionReceipt({ hash: evidenceHashTx });
console.log(JSON.stringify({ step: "evidence", openHash, evidenceHashTx, evidenceHash }));

/* 6. Verifier builds the payload from chain state, signs it, and the client checks the signer. */
const payload = await client.buildAttestation({ agreementId, milestoneId: 0, action: ACTION.APPROVE });
const typed = attestationTypedData(payload, registry, network.chainId);
const signature = await verifier.signTypedData(typed);
const recovered = await client.verifyAttestation(payload, signature, verifier.address);
if (!recovered) throw new Error("signature does not recover to the declared verifier");

const verifierWallet = walletFor(verifier);
const attestHash = await verifierWallet.writeContract({
  address: registry,
  abi: REACTIVE_EVENT_REGISTRY_ABI,
  functionName: "attest",
  args: [
    {
      eventId: payload.eventId,
      agreementId: payload.agreementId,
      milestoneId: payload.milestoneId,
      action: payload.action,
      evidenceHash: payload.evidenceHash,
      actionSequence: payload.actionSequence,
      deadline: payload.deadline,
    },
    signature,
  ],
});
await pub.waitForTransactionReceipt({ hash: attestHash });

/* 7. Anyone can now read the receipt straight from logs. */
const receipts = await client.readReceipts({ agreementId });
console.log(
  JSON.stringify(
    {
      step: "attested",
      attestHash,
      digest: client.attestationDigest(payload),
      receipt: receipts.at(-1),
      pendingForPayee: (await client.pendingWithdrawals(payee.address)).toString(),
    },
    null,
    2,
  ),
);
