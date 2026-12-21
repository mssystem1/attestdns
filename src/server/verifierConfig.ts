import { z } from "zod";
import type { Address } from "viem";

export const verifierEnvironmentNames = [
  "ATTESTDNS_VERIFIER_NETWORKS",
  "ATTESTDNS_BASE_VERIFIER_ADDRESS", "ATTESTDNS_ARBITRUM_VERIFIER_ADDRESS", "ATTESTDNS_XLAYER_VERIFIER_ADDRESS",
  "BASE_RPC_URL", "BASE_RPC_FALLBACK_URL", "ARBITRUM_RPC_URL", "ARBITRUM_RPC_FALLBACK_URL",
  "X_LAYER_RPC", "X_LAYER_RPC_FALLBACK",
] as const;
export type VerifierEnvironment = Partial<Record<typeof verifierEnvironmentNames[number], string>>;
export type VerifierNetworkKey = "base" | "arbitrum" | "xlayer";
export interface VerifierConfiguration {
  network: VerifierNetworkKey; chainId: number; caip2: string; address: Address; rpcUrls: readonly string[];
}
const deployments = {
  base: {
    chainId: 8453, address: "0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE",
    addressKey: "ATTESTDNS_BASE_VERIFIER_ADDRESS", rpcKey: "BASE_RPC_URL", fallbackKey: "BASE_RPC_FALLBACK_URL",
    rpc: "https://mainnet.base.org", fallback: "https://base-rpc.publicnode.com",
  },
  arbitrum: {
    chainId: 42161, address: "0x982Cef8d9F184566C2BeC48c4fb9b6e7B0b4A58B",
    addressKey: "ATTESTDNS_ARBITRUM_VERIFIER_ADDRESS", rpcKey: "ARBITRUM_RPC_URL", fallbackKey: "ARBITRUM_RPC_FALLBACK_URL",
    rpc: "https://arb1.arbitrum.io/rpc", fallback: "https://arbitrum-one-rpc.publicnode.com",
  },
  xlayer: {
    chainId: 196, address: "0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE",
    addressKey: "ATTESTDNS_XLAYER_VERIFIER_ADDRESS", rpcKey: "X_LAYER_RPC", fallbackKey: "X_LAYER_RPC_FALLBACK",
    rpc: "https://rpc.xlayer.tech", fallback: "https://xlayerrpc.okx.com",
  },
} as const;

/** Same bounded HTTPS RPC configuration is used for verifier reads and payment-asset readiness. */
export function readVerifierRpcUrls(network: VerifierNetworkKey, environment: VerifierEnvironment): readonly string[] {
  const deployment = deployments[network];
  const urls = [
    { name: deployment.rpcKey, value: environment[deployment.rpcKey] ?? deployment.rpc },
    { name: deployment.fallbackKey, value: environment[deployment.fallbackKey] ?? deployment.fallback },
  ].filter(item => item.value !== "");
  for (const item of urls) {
    if (!z.string().url().safeParse(item.value).success || new URL(item.value).protocol !== "https:") {
      throw new Error(item.name + " must be an HTTPS RPC URL.");
    }
  }
  return Object.freeze([...new Set(urls.map(item => item.value))]);
}

/** Configured deployments are candidates. Successful live proof verification is a separate capability gate. */
export function readVerifierConfiguration(environment: VerifierEnvironment): readonly VerifierConfiguration[] {
  const keys = [...new Set((environment.ATTESTDNS_VERIFIER_NETWORKS ?? "base").split(",").map(key => key.trim()).filter(Boolean))];
  if (keys.some(key => !Object.hasOwn(deployments, key))) {
    throw new Error("ATTESTDNS_VERIFIER_NETWORKS supports base, arbitrum and xlayer after qualification.");
  }
  return Object.freeze(keys.map(key => {
    const network = key as VerifierNetworkKey;
    const deployment = deployments[network];
    const address = environment[deployment.addressKey] ?? deployment.address;
    if (!/^0x[0-9a-fA-F]{40}$/.test(address) || /^0x0{40}$/i.test(address)) {
      throw new Error(deployment.addressKey + " must be a nonzero verifier contract address.");
    }
    return Object.freeze({ network, chainId: deployment.chainId, caip2: "eip155:" + deployment.chainId,
      address: address as Address, rpcUrls: readVerifierRpcUrls(network, environment) });
  }));
}
