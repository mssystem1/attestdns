import type { ReactNode } from "react";
import { createAppKit } from "@reown/appkit/react";
import { appKitNetworks, buildAppKitNetworks } from "./appkitNetworks";
import { WEB_NETWORKS, type WebNetworkKey } from "./networks";
export { appKitNetworks } from "./appkitNetworks";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { WagmiProvider } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { InjectedProvider } from "./wallet";

const projectId = String(import.meta.env.VITE_REOWN_PROJECT_ID || "").trim();
export const appKitEnabled = /^(1|true)$/i.test(String(import.meta.env.VITE_FEATURE_WALLET_APPKIT || "")) && Boolean(projectId);

const attestDNS = import.meta.env.BASE_URL === "/attestdns/";
const thesisStamp = import.meta.env.BASE_URL === "/thesisstamp/" || attestDNS;
const walletNetworks = thesisStamp ? buildAppKitNetworks(["base"]) : appKitNetworks;
const adapter = new WagmiAdapter({ projectId: projectId || "disabled", networks: walletNetworks });
const queryClient = new QueryClient();
export const appKit = createAppKit({
  adapters: [adapter], networks: walletNetworks, defaultNetwork: walletNetworks[0], projectId: projectId || "disabled",
  metadata: { name: attestDNS ? "AttestDNS by PULSE x402" : "PULSE", description: attestDNS ? "Verifiable HTTPS claims with Primus attestation and Base USDC payments." : "Global and Prediction intelligence, wallet-signed Spot execution, and an independent guarded Autopilot.", url: window.location.origin, icons: [`${window.location.origin}/brand/logo.png`] },
  features: { analytics: false, ...(thesisStamp && { email: false, socials: [] }) },
  enableWallets: appKitEnabled,
});
if (appKitEnabled) {
  appKit.subscribeNetwork((network) => {
    window.dispatchEvent(new CustomEvent("pulse:wallet-network-changed", { detail: { chainId: network.chainId } }));
  });
  appKit.subscribeAccount((account) => {
    const target = window as Window & { __pulseAppKitProvider?: InjectedProvider };
    if (account?.isConnected) target.__pulseAppKitProvider = appKit.getWalletProvider() as InjectedProvider;
    else delete target.__pulseAppKitProvider;
    window.dispatchEvent(new CustomEvent("pulse:wallet-session-changed", { detail: { connected: Boolean(account?.isConnected) } }));
  }, "eip155");
}

export function AppKitProvider({ children }: { children: ReactNode }) {
  return <WagmiProvider config={adapter.wagmiConfig}><QueryClientProvider client={queryClient}>{children}</QueryClientProvider></WagmiProvider>;
}

export function getAppKitProvider(): InjectedProvider | null {
  return appKitEnabled ? appKit.getWalletProvider() as InjectedProvider | null : null;
}

export async function selectAppKitNetwork(key: WebNetworkKey, onlyDisconnected = false): Promise<void> {
  if (!appKitEnabled || (onlyDisconnected && appKit.getAccount("eip155")?.isConnected)) return;
  const network = walletNetworks.find(chain => chain.id === WEB_NETWORKS[key].chainId);
  if (!network) throw new Error(`${WEB_NETWORKS[key].label} is not enabled in the wallet kit`);
  if (appKit.getCaipNetwork()?.id !== network.id) await appKit.switchNetwork(network, { throwOnFailure: true });
}

export async function connectAppKit(preferred?: WebNetworkKey, options: { fresh?: boolean } = {}): Promise<{ address: string; providerName: string }> {
  if (!appKitEnabled) throw new Error("Reown AppKit is not configured");
  if (options.fresh && appKit.getAccount("eip155")?.isConnected) await disconnectAppKit();
  if (preferred) await selectAppKitNetwork(preferred);
  const current = appKit.getAccount("eip155");
  if (!options.fresh && current?.isConnected && current.address) return { address: current.address, providerName: "Reown AppKit" };
  await appKit.open({ view: "Connect" });
  return new Promise((resolve, reject) => {
    let closeTimer: number | undefined;
    const finish = () => {
      window.clearTimeout(timeout);
      window.clearTimeout(closeTimer);
      unsubscribe();
      unsubscribeState?.();
    };
    const checkAccount = () => {
      const account = appKit.getAccount("eip155");
      if (!account?.isConnected || !account.address) return false;
      finish();
      resolve({ address: account.address, providerName: options.fresh ? appKit.getWalletInfo("eip155")?.name || "Reown AppKit" : "Reown AppKit" });
      return true;
    };
    const timeout = window.setTimeout(() => { finish(); reject(new Error("Wallet connection timed out")); }, 120_000);
    const unsubscribe = appKit.subscribeAccount(checkAccount, "eip155");
    const checkModal = ({ open }: { open: boolean }) => {
      window.clearTimeout(closeTimer);
      if (!open) closeTimer = window.setTimeout(() => {
        if (checkAccount()) return;
        finish();
        reject(new Error("Wallet picker closed. Choose a wallet to connect."));
      }, 450);
    };
    const unsubscribeState = options.fresh ? appKit.subscribeState(checkModal) : undefined;
    if (!checkAccount() && options.fresh) checkModal(appKit.getState());
  });
}

export async function disconnectAppKit(): Promise<void> {
  if (appKitEnabled) await appKit.disconnect("eip155");
}
