/**
 * Deploy ReactiveEventRegistry to an Arc network. Network selection is explicit and required.
 *
 *   node --experimental-transform-types scripts/deploy.ts --network arc-testnet --dry-run
 *   DEPLOYER_KEY=0x... node --experimental-transform-types scripts/deploy.ts --network arc-mainnet --dry-run
 *   DEPLOYER_KEY=0x... node --experimental-transform-types scripts/deploy.ts --network arc-mainnet --send
 *
 * --dry-run (the default) prints the deployer, its balance, the encoded size, the gas estimate, the
 * fee at the network's price and the exact verification plan. It never broadcasts. --send is the only
 * path that spends money, and it refuses on mainnet unless --confirm-mainnet is also passed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { type Abi, createPublicClient, createWalletClient, encodeDeployData, formatEther, formatGwei, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { NETWORKS, REGISTRY_ADDRESSES, eip712Domain, type NetworkName } from "../packages/core/src/index.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string, fallback?: string) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};

const networkName = value("network") as NetworkName | undefined;
if (!networkName || !(networkName in NETWORKS)) {
  console.error(`--network is required: ${Object.keys(NETWORKS).join(" | ")}`);
  process.exit(1);
}
const network = NETWORKS[networkName];
const broadcast = flag("send");
const confirmed = flag("confirm-mainnet");
if (broadcast && !network.testnet && !confirmed) {
  console.error(
    `Refusing to broadcast on ${network.name} (chain ${network.chainId}) without --confirm-mainnet.\n` +
      "Mainnet spends real USDC. Run --dry-run, get the fee approved, then pass --confirm-mainnet.",
  );
  process.exit(1);
}

const artifactPath = new URL("../contracts/out/ReactiveEventRegistry.sol/ReactiveEventRegistry.json", import.meta.url);
const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as {
  abi: Abi;
  bytecode: { object: `0x${string}` };
};

const usdc = (value("usdc") ?? network.usdc) as `0x${string}`;
const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args: [usdc] });

const chain = {
  id: network.chainId,
  name: network.name,
  nativeCurrency: network.nativeCurrency,
  rpcUrls: { default: { http: [network.rpcUrl] } },
};
const pub = createPublicClient({ chain, transport: http(network.rpcUrl) });

const gasPrice = value("gas-price") ? BigInt(value("gas-price")!) : await pub.getGasPrice();
const maxFeePerGas = gasPrice * 2n > 30_000_000_000n ? gasPrice * 2n : 30_000_000_000n;

const chainIdHex = await pub.getChainId();
if (chainIdHex !== network.chainId) {
  console.error(`RPC reports chain ${chainIdHex}, expected ${network.chainId} for ${network.name}`);
  process.exit(1);
}

const key = (process.env.DEPLOYER_KEY ?? "") as `0x${string}`;
const account = /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key) : null;
const balance = account ? await pub.getBalance({ address: account.address }) : 0n;

let estimate: bigint;
try {
  estimate = await pub.estimateGas({ ...(account ? { account: account.address } : {}), data });
} catch (error) {
  console.error(`gas estimation failed: ${(error as Error).message}`);
  console.error("a deployer key with a funded balance on this network is required");
  process.exit(1);
}
const gasWithMargin = estimate * 12n / 10n;
const fee = gasWithMargin * maxFeePerGas;

const plan = {
  network: network.name,
  chainId: network.chainId,
  rpc: network.rpcUrl,
  mode: broadcast ? "BROADCAST" : "dry-run",
  constructor: { usdc },
  bytecodeBytes: (artifact.bytecode.object.length - 2) / 2,
  deployer: account?.address ?? null,
  deployerBalanceUSDC: account ? formatEther(balance) : null,
  gasEstimate: estimate.toString(),
  gasWithMargin: gasWithMargin.toString(),
  maxFeePerGasGwei: formatGwei(maxFeePerGas),
  worstCaseFeeUSDC: formatEther(fee),
  existingDeployment: REGISTRY_ADDRESSES[network.name] ?? null,
  verificationPlan: [
    `forge verify-contract <address> src/ReactiveEventRegistry.sol:ReactiveEventRegistry --chain ${network.chainId} --constructor-args $(cast abi-encode "constructor(address)" ${usdc}) --verifier sourcify`,
    "Sourcify: confirm exact_match for creation and runtime bytecode",
    `Blockscout/explorer: confirm is_verified is true at ${network.explorerUrl}/address/<address>`,
    "Re-read ATTESTATION_TYPEHASH and domainSeparator() from the deployment and compare with",
    `  ${network.name}: typehash 0xbd98049b22aa4d02df4b7ba3637fc2429ddadf184222859ef0f55f0808bfe984`,
    "  domain separator computed from {name: ReactiveEventProtocol, version: 1, chainId, verifyingContract}",
    "Record the address, tx hash, block, gas used and both hashes in the deployment manifest.",
  ],
  domainPreview: account ? null : "domain is computed from the deployed address; see verification plan",
};

if (!broadcast) {
  console.log(JSON.stringify(plan, null, 2));
  process.exit(0);
}

if (!account) {
  console.error("DEPLOYER_KEY is required to broadcast");
  process.exit(1);
}
if (balance < fee) {
  console.error(`deployer has ${formatEther(balance)} USDC, needs at least ${formatEther(fee)} for the fee`);
  process.exit(1);
}

const wallet = createWalletClient({ account, chain, transport: http(network.rpcUrl) });
const hash = await wallet.sendTransaction({
  data,
  gas: gasWithMargin,
  maxFeePerGas,
  maxPriorityFeePerGas: 0n,
});
const receipt = await pub.waitForTransactionReceipt({ hash });
if (receipt.status !== "success" || !receipt.contractAddress) {
  console.error(JSON.stringify({ error: "deployment reverted", hash }, null, 2));
  process.exit(1);
}

const deployment = {
  network: network.name,
  chainId: network.chainId,
  registry: receipt.contractAddress,
  txHash: hash,
  blockNumber: Number(receipt.blockNumber),
  gasUsed: Number(receipt.gasUsed),
  feeUSDC: formatEther(receipt.gasUsed * receipt.effectiveGasPrice),
  usdc,
  domain: eip712Domain(receipt.contractAddress, network.chainId),
};
writeFileSync(new URL(`../deployments/${network.name}.json`, import.meta.url), JSON.stringify(deployment, null, 2));
console.log(JSON.stringify(deployment, null, 2));
console.log("\nNow run the verification plan above, then set REGISTRY_ADDRESSES in packages/core/src/chain.ts.");
