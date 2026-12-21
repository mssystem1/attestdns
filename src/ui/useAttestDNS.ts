import { useEffect, useRef, useState } from "react";
import { stringToHex } from "viem";
import { verifyRequestSchema, type Catalog } from "../shared/contracts";
import { connectWallet, createWalletPaidFetch, disconnectWallet, getInjectedProvider, wasWalletDisconnected, type WalletConnection } from "../pulse/wallet";
import { fetchNetworkBalances, switchWalletNetwork } from "../pulse/networks";
import { accessHeaders, apiBase, jsonRequest, reviewRequest, usdc, type Claim, type Receipt, type Review, type UiJob } from "./api";

export const newClaim = (index = 1): Claim => ({ name: index === 1 ? "status" : "field" + index, path: "$.status", operation: "reveal" });
const recoveryKey = (wallet: string) => "attestdns:recovery:" + wallet.toLowerCase();
export function useAttestDNS() {
  const [wallet, setWallet] = useState<WalletConnection | null>(null);
  const [drawer, setDrawer] = useState(false); const [balances, setBalances] = useState<{ native: number; payment: number } | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false); const [chain, setChain] = useState("");
  const [url, setUrl] = useState(""); const [claims, setClaims] = useState<Claim[]>([newClaim()]);
  const [catalog, setCatalog] = useState<Catalog | null>(null); const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(""); const [error, setError] = useState("");
  const [job, setJob] = useState<UiJob | null>(null); const [recovery, setRecovery] = useState(""); const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [session, setSession] = useState(""); const [history, setHistory] = useState<UiJob[]>([]); const [next, setNext] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false); const [clock, setClock] = useState(Date.now());
  const epoch = useRef(0); const actionRunning = useRef(false); const resultRef = useRef<HTMLElement>(null); const drawerFocus = useRef<HTMLElement | null>(null);
  const address = wallet?.address ?? null;
  const available = catalog?.dynamicUrlsAvailable === true && catalog.paymentNetworks.includes("eip155:8453");
  const active = Boolean(job && !["completed", "failed", "cancelled"].includes(job.stage));
  const enough = balances !== null && review !== null && balances.payment >= Number(usdc(review.terms.amount));
  async function action(task: () => Promise<void>, description: string) {
    if (actionRunning.current) return; actionRunning.current = true; setError(""); setBusy(description);
    try { await task(); } catch (e) { setError(e instanceof Error ? e.message : "This action could not be completed."); }
    finally { setBusy(""); actionRunning.current = false; }
  }
  useEffect(() => {
    void jsonRequest("/catalog").then(({ data }) => setCatalog(data)).catch(e => setError(e.message));
    const timer = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (wasWalletDisconnected()) return; const provider = getInjectedProvider(); if (!provider) return;
    void provider.request({ method: "eth_accounts" }).then(accounts => { if (Array.isArray(accounts) && /^0x[a-fA-F0-9]{40}$/.test(accounts[0])) setWallet({ address: accounts[0], provider, providerName: "Connected wallet" }); }).catch(() => undefined);
  }, []);
  async function refreshBalances(fresh = true) {
    if (!address) return; const generation = epoch.current; setBalanceLoading(true); setBalances(null);
    try { const value = await fetchNetworkBalances(address, "base", fresh); if (epoch.current === generation) setBalances(value); }
    catch { if (epoch.current === generation) setError("Base balances are unavailable. Refresh before paying."); }
    finally { if (epoch.current === generation) setBalanceLoading(false); }
  }
  useEffect(() => {
    epoch.current++; setSession(""); setHistory([]); setNext(null); setReview(null); setJob(null); setReceipt(null); setRecovery(""); setBalances(null);
    if (!wallet) return; void refreshBalances(); const generation = epoch.current; const provider = wallet.provider;
    void provider.request({ method: "eth_chainId" }).then(value => { if (generation === epoch.current) setChain(String(value)); }).catch(() => setChain(""));
    const accountsChanged = (accounts: unknown) => {
      if (!Array.isArray(accounts) || !/^0x[a-fA-F0-9]{40}$/.test(accounts[0])) setWallet(null);
      else if (accounts[0].toLowerCase() !== wallet.address.toLowerCase()) setWallet({ ...wallet, address: accounts[0] });
    };
    const chainChanged = (value: unknown) => { setChain(String(value)); setReview(null); void refreshBalances(); };
    provider.on?.("accountsChanged", accountsChanged); provider.on?.("chainChanged", chainChanged);
    try {
      const saved = JSON.parse(sessionStorage.getItem(recoveryKey(wallet.address)) ?? "null");
      if (/^att_[a-f0-9]{32}$/.test(saved?.id) && /^[A-Za-z0-9_-]{43}$/.test(saved?.token)) {
        setRecovery(saved.token); void jsonRequest("/jobs/" + saved.id, { headers: accessHeaders(saved.token) }).then(({ data }) => { if (generation === epoch.current) setJob(data.job); }).catch(() => undefined);
      }
    } catch { /* Wallet history still provides recovery when device storage is unavailable. */ }
    return () => { epoch.current++; provider.removeListener?.("accountsChanged", accountsChanged); provider.removeListener?.("chainChanged", chainChanged); };
  }, [wallet?.address, wallet?.provider]);
  useEffect(() => {
    if (!drawer || !wallet) return;
    const timer = setInterval(() => { void refreshBalances(); }, 10_000);
    return () => clearInterval(timer);
  }, [drawer, wallet?.address, wallet?.provider]);
  useEffect(() => {
    if (!job || !wallet || (!recovery && !session)) return;
    const controller = new AbortController(); const generation = epoch.current; let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const { data } = await jsonRequest("/jobs/" + job!.id, { headers: accessHeaders(recovery, session), signal: controller.signal });
        if (generation !== epoch.current) return; setJob(data.job);
        if (data.job.stage === "completed") {
          const received = await jsonRequest("/jobs/" + job!.id + "/receipt", { headers: accessHeaders(recovery, session), signal: controller.signal });
          if (generation === epoch.current) { setReceipt(received.data); void refreshBalances(); resultRef.current?.focus(); } return;
        }
        if (!["failed", "cancelled"].includes(data.job.stage)) timer = setTimeout(poll, 2200);
      } catch (e) {
        if (!controller.signal.aborted && generation === epoch.current) { setError(e instanceof Error ? e.message : "Job status is unavailable. Resume the same job."); timer = setTimeout(poll, 6000); }
      }
    }
    void poll(); return () => { controller.abort(); clearTimeout(timer); };
  }, [job?.id, recovery, session, wallet?.address]);
  useEffect(() => {
    if (!drawer) return; drawerFocus.current = document.activeElement as HTMLElement; document.body.classList.add("drawer-open");
    const focusable = () => [...document.querySelectorAll<HTMLElement>('.wallet-drawer button:not(:disabled), .wallet-drawer input:not(:disabled), .wallet-drawer a[href]')].filter(item => item.offsetParent !== null);
    const timer = setTimeout(() => focusable()[0]?.focus(), 0);
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawer(false);
      if (event.key === "Tab") { const items = focusable(); const first = items[0]; const last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener("keydown", key); return () => { clearTimeout(timer); document.body.classList.remove("drawer-open"); document.removeEventListener("keydown", key); drawerFocus.current?.focus(); };
  }, [drawer, wallet?.address, chain]);
  async function connect(method: "okx" | "other") { await action(async () => { const connected = await connectWallet("base", method, { fresh: method === "other" }); setWallet(connected); setDrawer(true); }, "Connecting wallet"); }
  function edit(index: number, patch: Partial<Claim>) { setReview(null); setClaims(list => list.map((claim, i) => i === index ? { ...claim, ...patch } : claim)); }
  async function reviewClaim() {
    if (!wallet) { setDrawer(true); return; }
    await action(async () => {
      const request = verifyRequestSchema.safeParse({ targetUrl: url.trim(), claims, recipient: wallet.address });
      if (!request.success) throw new Error(request.error.issues.map(issue => issue.message).join(". "));
      const generation = epoch.current; const value = await reviewRequest(request.data);
      if (generation === epoch.current) { setReview(value); setReceipt(null); setJob(null); }
    }, "Checking the source and fee");
  }
  async function pay() {
    if (!wallet || !review) return; if (!enough) { setDrawer(true); return; }
    await action(async () => {
      if (review.expiresAt <= Date.now()) throw new Error("This quote expired. Review the request again before signing.");
      const generation = epoch.current; await switchWalletNetwork(wallet.provider, "base");
      const live = await fetchNetworkBalances(wallet.address, "base", true);
      if (generation !== epoch.current) return;
      setBalances(live);
      if (live.payment < Number(usdc(review.terms.amount))) { setDrawer(true); throw new Error("Fund the reviewed native-USDC fee before signing."); }
      const paidFetch = await createWalletPaidFetch(wallet.address, "base", { approvedAmounts: { "/attestdns/api/verify": review.terms.amount }, expectedPayTo: review.terms.payTo });
      try { sessionStorage.setItem(recoveryKey(wallet.address), JSON.stringify({ id: review.jobId, token: review.recoveryToken })); } catch { /* Wallet history remains available. */ }
      try {
        const response = await paidFetch(apiBase + "/verify", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": review.idempotencyKey,
          "ATTESTDNS-QUOTE": review.quoteId, ...accessHeaders(review.recoveryToken) }, body: JSON.stringify(review.request) });
        const data = await response.json(); if (!response.ok) throw new Error(data.error?.message ?? "Payment was not accepted. Resume the original job.");
        if (generation === epoch.current) { setRecovery(review.recoveryToken); setJob(data.job); setReview(null); }
      } catch (error) {
        if (generation !== epoch.current) return;
        // A lost response can follow successful authorization. Look up the original
        // job with its existing capability; never request another payment signature.
        try {
          const { data } = await jsonRequest("/jobs/" + review.jobId, { headers: accessHeaders(review.recoveryToken), signal: AbortSignal.timeout(5000) });
          if (generation !== epoch.current) return;
          if (data.job?.id === review.jobId) { setRecovery(review.recoveryToken); setJob(data.job); setReview(null); return; }
        } catch { /* Preserve the original error and the saved reload recovery reference. */ }
        throw error;
      }
    }, "Approve the USDC payment in your wallet");
  }
  async function openHistory(cursor?: string) {
    if (!wallet) { setDrawer(true); return; }
    setHistoryOpen(true); await action(async () => {
      const generation = epoch.current; let token = session;
      if (!token) {
        const challenge = (await jsonRequest("/auth/challenge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet: wallet.address }) })).data;
        const signature = await wallet.provider.request({ method: "personal_sign", params: [stringToHex(challenge.message), wallet.address] });
        const authorized = (await jsonRequest("/auth/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet: wallet.address, nonce: challenge.nonce, signature }) })).data;
        if (generation !== epoch.current || authorized.wallet !== wallet.address.toLowerCase()) return;
        token = authorized.token; setSession(token);
      }
      try {
        const { data } = await jsonRequest("/history" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""), { headers: accessHeaders(undefined, token) });
        if (generation === epoch.current) { setHistory(old => cursor ? [...old, ...data.jobs] : data.jobs); setNext(data.next); }
      } catch (e) { setSession(""); throw e; }
    }, "Opening private wallet history");
  }
  async function resume(item = job) {
    if (!item) return; await action(async () => {
      const headers = accessHeaders(item.id === job?.id ? recovery : undefined, session); const generation = epoch.current;
      const { data } = await jsonRequest("/jobs/" + item.id + "/resume", { method: "POST", headers });
      if (generation !== epoch.current) return; setReceipt(null); setJob(data.job); if (item.id !== job?.id) setRecovery("");
      if (data.job.stage === "completed") { const result = await jsonRequest("/jobs/" + item.id + "/receipt", { headers }); if (generation === epoch.current) setReceipt(result.data); }
    }, "Resuming your attestation");
  }
  async function cancel() { if (!job) return; await action(async () => { const { data } = await jsonRequest("/jobs/" + job.id, { method: "DELETE", headers: accessHeaders(recovery, session) }); setJob(data.job); }, "Cancelling"); }
  function download() { if (!receipt) return; const url = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2)], { type: "application/json" })); const link = document.createElement("a"); link.href = url; link.download = receipt.id + ".json"; link.click(); URL.revokeObjectURL(url); }
  function verifyAgain() { if (!receipt) return; setUrl(receipt.request.targetUrl ?? ""); setClaims(receipt.request.claims ?? [newClaim()]); setReceipt(null); setJob(null); setReview(null); }
  return { wallet, address, drawer, setDrawer, balances, balanceLoading, chain, url, setUrl, claims, setClaims, catalog, review, setReview,
    busy, error, setError, job, receipt, history, next, historyOpen, clock, resultRef, available, active, enough, action,
    refreshBalances, connect, edit, reviewClaim, pay, openHistory, resume, cancel, download, verifyAgain,
    switchNetwork: () => action(async () => { if (wallet) { await switchWalletNetwork(wallet.provider, "base"); await refreshBalances(); } }, "Switching to Base"),
    disconnect: () => action(async () => { await disconnectWallet(wallet?.provider); setWallet(null); }, "Disconnecting") };
}
