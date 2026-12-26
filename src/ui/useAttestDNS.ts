import { useEffect, useRef, useState } from "react";
import { stringToHex } from "viem";
import { requestedClaims, sourceCheckSchema, verifyRequestSchema, type Catalog, type SourceCheck, type SourceField } from "../shared/contracts";
import { connectWallet, createWalletPaidFetch, disconnectWallet, getInjectedProvider, wasWalletDisconnected, type WalletConnection } from "../pulse/wallet";
import { fetchNetworkBalances, switchWalletNetwork } from "../pulse/networks";
import { accessHeaders, apiBase, jsonRequest, reviewRequest, usdc, type Claim, type Receipt, type Review, type UiJob } from "./api";
import { verificationReport, reportMarkdown } from "../shared/report";

export function newClaim(field: SourceField, existing: readonly Claim[]): Claim {
  let index = existing.length + 1;
  while (existing.some(item => item.name === "field" + index)) index++;
  return { name: "field" + index, path: field.path, operation: "reveal" };
}
const recoveryKey = (wallet: string) => "attestdns:recovery:" + wallet.toLowerCase();
function saveFile(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
export function useAttestDNS() {
  const [wallet, setWallet] = useState<WalletConnection | null>(null);
  const [drawer, setDrawer] = useState(false); const [balances, setBalances] = useState<{ native: number; payment: number } | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false); const [chain, setChain] = useState("");
  const [url, setUrl] = useState(""); const [claims, setClaims] = useState<Claim[]>([]);
  const [fields, setFields] = useState<SourceField[]>([]);
  const [sourceCheck, setSourceCheck] = useState<SourceCheck | null>(null);
  const [sourceError, setSourceError] = useState("");
  const [catalog, setCatalog] = useState<Catalog | null>(null); const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(""); const [error, setError] = useState("");
  const [job, setJob] = useState<UiJob | null>(null); const [recovery, setRecovery] = useState(""); const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [session, setSession] = useState(""); const [history, setHistory] = useState<UiJob[]>([]); const [next, setNext] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false); const [clock, setClock] = useState(Date.now());
  const epoch = useRef(0); const networkRevision = useRef(0); const actionRunning = useRef(false); const resultRef = useRef<HTMLElement>(null); const drawerFocus = useRef<HTMLElement | null>(null);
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
    const chainChanged = (value: unknown) => { networkRevision.current++; setChain(String(value)); setReview(null); void refreshBalances(); };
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
        if (controller.signal.aborted || generation !== epoch.current) return;
        setJob(data.job);
        if (data.job.stage === "completed") {
          const received = await jsonRequest("/jobs/" + job!.id + "/receipt", { headers: accessHeaders(recovery, session), signal: controller.signal });
          if (!controller.signal.aborted && generation === epoch.current) { setReceipt(received.data); void refreshBalances(); } return;
        }
        if (!["failed", "cancelled"].includes(data.job.stage)) timer = setTimeout(poll, 2200);
      } catch (e) {
        if (!controller.signal.aborted && generation === epoch.current) { setError(e instanceof Error ? e.message : "Job status is unavailable. Resume the same job."); timer = setTimeout(poll, 6000); }
      }
    }
    void poll(); return () => { controller.abort(); clearTimeout(timer); };
  }, [job?.id, recovery, session, wallet?.address]);
  useEffect(() => {
    if (receipt || job?.stage === "failed" || job?.stage === "cancelled") resultRef.current?.focus();
  }, [receipt?.id, job?.id, job?.stage]);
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
  function changeSource(target: string) {
    setUrl(target); setFields([]); setSourceCheck(null); setSourceError(""); setReview(null);
  }
  async function loadSource(target = url, example = false, previous?: readonly Claim[]) {
    await action(async () => {
      const address = target.trim();
      const targetUrl = /^[a-z][a-z\d+.-]*:/i.test(address) ? address : "https://" + address;
      changeSource(targetUrl);
      try {
        const { data } = await jsonRequest("/source/check", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targetUrl }),
        });
        const checked = sourceCheckSchema.parse(data);
        setSourceCheck(checked); setUrl(checked.website.url);
        const preview = checked.preview;
        if (!preview) { setClaims([]); return; }
        const first = preview.fields[0];
        if (!first) throw new Error("The source has no supported fields to select.");
        setUrl(preview.sourceUrl); setFields(preview.fields);
        if (previous?.length) setClaims(previous.map(item => ({ ...item })));
        else if (example && preview.fields.some(item => item.path === "$.status")) {
          setClaims([{ name: "status", path: "$.status", operation: "equals", value: "READY" }]);
        } else setClaims([newClaim(first, [])]);
      } catch (error) {
        setSourceError(error instanceof Error && error.name !== "ZodError" ? error.message : "The source preview is unavailable. Try again.");
      }
    }, "Checking website and data");
  }
  async function reviewClaim() {
    if (!wallet) { setDrawer(true); return; }
    await action(async () => {
      setSourceError(""); setReview(null);
      const request = verifyRequestSchema.safeParse({ targetUrl: url.trim(), claims, recipient: wallet.address });
      if (!request.success) { setSourceError(request.error.issues.map(issue => issue.message).join(". ")); return; }
      const generation = epoch.current; const network = networkRevision.current;
      try {
        const value = await reviewRequest(request.data);
        if (generation === epoch.current && network === networkRevision.current) {
          setReview(value); setReceipt(null); setJob(null);
        }
      } catch (error) {
        if (generation === epoch.current) setSourceError(error instanceof Error ? error.message : "The report could not be reviewed.");
      }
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
      const terminal = ["completed", "failed", "cancelled"].includes(item.stage);
      const { data } = await jsonRequest("/jobs/" + item.id + (terminal ? "" : "/resume"), { method: terminal ? "GET" : "POST", headers });
      if (generation !== epoch.current) return;
      if (item.id !== job?.id) { setReceipt(null); setRecovery(""); }
      setJob(data.job);
      if (data.job.stage === "completed") {
        const result = await jsonRequest("/jobs/" + item.id + "/receipt", { headers });
        if (generation === epoch.current) { setReceipt(result.data); resultRef.current?.focus(); }
      } else resultRef.current?.focus();
    }, item.stage === "completed" ? "Opening report" : "Opening verification details");
  }
  async function cancel() { if (!job) return; await action(async () => { const { data } = await jsonRequest("/jobs/" + job.id, { method: "DELETE", headers: accessHeaders(recovery, session) }); setJob(data.job); }, "Cancelling"); }
  function download() { if (receipt) saveFile(receipt.id + ".json", JSON.stringify(receipt, null, 2), "application/json"); }
  function downloadReport() { if (receipt) saveFile(receipt.id + "-report.md", reportMarkdown(verificationReport(receipt)), "text/markdown"); }
  function downloadWebsiteCheck() {
    if (sourceCheck) saveFile(sourceCheck.website.hostname + "-https-check.json", JSON.stringify(sourceCheck.website, null, 2), "application/json");
  }
  function verifyAgain() {
    if (!receipt?.request.targetUrl) return;
    const request = receipt.request;
    setReceipt(null); setJob(null); setReview(null);
    document.getElementById("source")?.focus();
    void loadSource(request.targetUrl, false, requestedClaims(request));
  }
  return { wallet, address, drawer, setDrawer, balances, balanceLoading, chain, url, changeSource, claims, setClaims, catalog, review, setReview,
    busy, error, setError, sourceError, sourceCheck, job, receipt, history, next, historyOpen, clock, resultRef, available, active, enough, action, fields, loadSource, downloadReport, downloadWebsiteCheck,
    editRequest: () => { setJob(null); setReceipt(null); setReview(null); document.getElementById("source")?.focus(); },
    refreshBalances, connect, edit, reviewClaim, pay, openHistory, resume, cancel, download, verifyAgain,
    switchNetwork: () => action(async () => { if (wallet) { await switchWalletNetwork(wallet.provider, "base"); await refreshBalances(); } }, "Switching to Base"),
    disconnect: () => action(async () => { await disconnectWallet(wallet?.provider); setWallet(null); }, "Disconnecting") };
}
