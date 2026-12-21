export type InjectedProvider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, handler: (...args: unknown[]) => void) => void;
  disconnect?: () => Promise<void> | void;
  chainId?: string;
  selectedAddress?: string | null;
  isOkxWallet?: boolean;
  isMetaMask?: boolean;
  isRabby?: boolean;
  isCoinbaseWallet?: boolean;
  providers?: InjectedProvider[];
};

export type WalletConnection = { address: string; providerName: string; provider: InjectedProvider };
export type BrowserWallet = { providerName: string; provider: InjectedProvider; rdns?: string };
export type Eip6963ProviderDetail = { info?: { name?: string; rdns?: string }; provider?: InjectedProvider };
type OkxWallet = Partial<InjectedProvider> & { ethereum?: InjectedProvider };

declare global {
  interface Window { okxwallet?: OkxWallet }
}

export type WalletWindow = Window & {
  ethereum?: InjectedProvider;
  __pulseCircleProvider?: InjectedProvider;
  __pulseAppKitProvider?: InjectedProvider;
  __pulseDirectProvider?: InjectedProvider;
};

const directoryKey = Symbol.for("pulse.browserWallets");
type WalletDirectory = { announced: Eip6963ProviderDetail[]; listeners: Set<() => void> };

export function isProvider(value: unknown): value is InjectedProvider {
  return Boolean(value && typeof (value as InjectedProvider).request === "function");
}

function directory(): WalletDirectory | undefined {
  if (typeof window === "undefined") return;
  const host = window as Window & { [directoryKey]?: WalletDirectory };
  if (host[directoryKey]) return host[directoryKey];
  const state: WalletDirectory = { announced: [], listeners: new Set() };
  host[directoryKey] = state;
  window.addEventListener("eip6963:announceProvider", ((event: CustomEvent<Eip6963ProviderDetail>) => {
    const detail = event.detail;
    if (!isProvider(detail?.provider) || state.announced.some(item => item.provider === detail.provider)) return;
    state.announced.push(detail);
    for (const notify of state.listeners) notify();
  }) as EventListener);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  return state;
}

function isOkxDetail(detail: Eip6963ProviderDetail): boolean {
  const identity = `${detail.info?.name || ""} ${detail.info?.rdns || ""}`.toLowerCase();
  return Boolean(detail.provider?.isOkxWallet || /\bokx\b|okex/.test(identity));
}

export function findOkxProvider(scope?: Pick<WalletWindow, "okxwallet" | "ethereum">,
  announced: readonly Eip6963ProviderDetail[] = directory()?.announced ?? []): InjectedProvider | null {
  const host = scope ?? (typeof window === "undefined" ? undefined : window as WalletWindow);
  if (!host) return null;
  const okx = host.okxwallet;
  if (isProvider(okx)) return okx;
  if (isProvider(okx?.ethereum)) return okx.ethereum;
  if (isProvider(host.ethereum) && host.ethereum.isOkxWallet) return host.ethereum;
  const legacy = Array.isArray(host.ethereum?.providers) ? host.ethereum.providers : [];
  return legacy.find(provider => isProvider(provider) && provider.isOkxWallet) ??
    announced.find(isOkxDetail)?.provider ?? null;
}

export function walletProviderName(provider: InjectedProvider): string {
  if (provider.isOkxWallet) return "OKX Wallet";
  if (provider.isRabby) return "Rabby";
  if (provider.isCoinbaseWallet) return "Base Account / Coinbase Wallet";
  if (provider.isMetaMask) return "MetaMask";
  return "Browser wallet";
}

export function listBrowserWallets(): BrowserWallet[] {
  const state = directory();
  if (!state) return [];
  const wallets: BrowserWallet[] = state.announced.flatMap(detail => {
    if (!detail.provider) return [];
    const name = typeof detail.info?.name === "string" ? detail.info.name.trim().slice(0, 64) : "";
    const rdns = typeof detail.info?.rdns === "string" ? detail.info.rdns.slice(0, 100) : undefined;
    return [{ provider: detail.provider, providerName: name || walletProviderName(detail.provider), rdns }];
  });
  const host = window as WalletWindow;
  const okx = findOkxProvider(host, state.announced);
  const legacy = Array.isArray(host.ethereum?.providers) ? host.ethereum.providers : [host.ethereum];
  for (const provider of [okx, ...legacy]) {
    if (!isProvider(provider) || wallets.some(wallet => wallet.provider === provider)) continue;
    const providerName = provider === okx ? "OKX Wallet" : walletProviderName(provider);
    if (wallets.some(wallet => wallet.providerName.toLowerCase() === providerName.toLowerCase())) continue;
    wallets.push({ provider, providerName });
  }
  return wallets;
}

export function observeBrowserWallets(onWallets: (wallets: BrowserWallet[]) => void): () => void {
  const state = directory();
  if (!state) return () => {};
  const update = () => onWallets(listBrowserWallets());
  state.listeners.add(update);
  window.addEventListener("ethereum#initialized", update);
  update();
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  return () => {
    state.listeners.delete(update);
    window.removeEventListener("ethereum#initialized", update);
  };
}

export async function walletRequest(provider: InjectedProvider, args: { method: string; params?: unknown[] }, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  // Call the selected provider within the wallet button's click handler.
  const request = provider.request(args);
  if (!signal) return request;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    })]);
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

export async function requestBrowserWallet(wallet: BrowserWallet, signal?: AbortSignal): Promise<WalletConnection> {
  const accounts = await walletRequest(wallet.provider, { method: "eth_requestAccounts" }, signal);
  if (!Array.isArray(accounts) || typeof accounts[0] !== "string" || !/^0x[\da-f]{40}$/i.test(accounts[0])) {
    throw new Error(`${wallet.providerName} returned no account. Unlock the wallet and try again.`);
  }
  return { address: accounts[0], providerName: wallet.providerName, provider: wallet.provider };
}
