/**
 * Networks this protocol is deployed to. Everything is parameterised: no module hardcodes a chain id,
 * an RPC URL or a registry address, so a fork can point at its own deployment.
 */
export type NetworkName = "arc-testnet" | "arc-mainnet";

export interface NetworkConfig {
  name: NetworkName;
  chainId: number;
  rpcUrl: string;
  wsUrl: string;
  explorerUrl: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  /** ERC-20 view of Arc's native USDC: 6 decimals, unlike the 18-decimal native balance. */
  usdc: `0x${string}`;
  /** CCTP domain, for cross-chain funding of the payer. */
  cctpDomain: number;
  testnet: boolean;
}

export const TESTNET: NetworkConfig = {
  name: "arc-testnet",
  chainId: 5042002,
  rpcUrl: "https://rpc.testnet.arc.io",
  wsUrl: "wss://rpc.testnet.arc.io",
  explorerUrl: "https://explorer.testnet.arc.io",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  usdc: "0x3600000000000000000000000000000000000000",
  cctpDomain: 26,
  testnet: true,
};

export const MAINNET: NetworkConfig = {
  name: "arc-mainnet",
  chainId: 5042,
  rpcUrl: "https://rpc.mainnet.arc.io",
  wsUrl: "wss://rpc.mainnet.arc.io",
  explorerUrl: "https://explorer.mainnet.arc.io",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  usdc: "0x3600000000000000000000000000000000000000",
  cctpDomain: 26,
  testnet: false,
};

export const NETWORKS: Record<NetworkName, NetworkConfig> = {
  "arc-testnet": TESTNET,
  "arc-mainnet": MAINNET,
};

export const networkByName = (name: string): NetworkConfig => {
  const found = NETWORKS[name as NetworkName];
  if (!found) throw new Error(`unknown network "${name}"; use ${Object.keys(NETWORKS).join(" or ")}`);
  return found;
};

/** Registry deployments per network. A fork adds its own; mainnet is filled in when it is deployed. */
export const REGISTRY_ADDRESSES: Partial<Record<NetworkName, `0x${string}`>> = {
  "arc-testnet": "0xe061688ea455d9b13801f7b52b99407d9514ad62",
};

export const EIP712_DOMAIN_NAME = "ReactiveEventProtocol" as const;
export const EIP712_DOMAIN_VERSION = "1" as const;

export function eip712Domain(verifyingContract: `0x${string}`, chainId: number) {
  return {
    name: EIP712_DOMAIN_NAME,
    version: EIP712_DOMAIN_VERSION,
    chainId,
    verifyingContract,
  } as const;
}

export const explorerTxUrl = (network: NetworkConfig, hash: string) => `${network.explorerUrl}/tx/${hash}`;
export const explorerAddressUrl = (network: NetworkConfig, address: string) =>
  `${network.explorerUrl}/address/${address}`;
