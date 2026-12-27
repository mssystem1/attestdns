import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import { preview, type PreviewServer } from "vite";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hexToString } from "viem";
import { createApp } from "../src/server/app.js";
import { createAttestationService } from "../src/server/attestationService.js";
import { createMemoryJournal } from "../src/server/journalStore.js";
import { createWalletSessions } from "../src/server/walletSession.js";
import { SourcePolicy, SourcePolicyError } from "../src/server/sourcePolicy.js";
import { ProofExecutionError } from "../src/server/publicProofProtocol.js";
import { fixturePaymentConfiguration } from "../src/testing/basePaymentFixture.js";
import { apiVersion, productName } from "../src/shared/contracts.js";
import type { PublicProofEngine } from "../src/server/publicProofEngine.js";

const chrome = [process.env.ATTESTDNS_TEST_CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(value => value && existsSync(value));
let webOrigin = process.env.ATTESTDNS_TEST_WEB_ORIGIN;
let web: PreviewServer | undefined;
before(async () => {
  if (webOrigin) return;
  assert.ok(existsSync(new URL("../web-dist/index.html", import.meta.url)), "Run npm run build:web before browser tests");
  web = await preview({ root: fileURLToPath(new URL("../", import.meta.url)), preview: { host: "127.0.0.1", port: 0 } });
  const address = web.httpServer.address(); assert.ok(address && typeof address !== "string");
  webOrigin = "http://127.0.0.1:" + address.port;
});
after(async () => { if (web) { web.httpServer.closeAllConnections(); await new Promise<void>(resolve => web!.httpServer.close(() => resolve())); } });

async function fixture(context: TestContext, options: { holdProof?: boolean; holdCheckpoint?: boolean; losePaidResponse?: boolean; payment?: bigint; denyData?: boolean } = {}) {
  assert.ok(chrome, "Install Chrome or set ATTESTDNS_TEST_CHROME. No automatic browser download is performed.");
  const account = privateKeyToAccount(generatePrivateKey()); const store = createMemoryJournal();
  const state = { connected: false, decline: false, chain: "0x2105", payment: options.payment ?? 1_000_000n,
    native: options.payment === 0n ? 1_000_000_000_000_000n : 0n, losePaidResponse: options.losePaidResponse ?? false,
    proofs: 0, websiteChecks: 0, settlements: 0, fundingTransactions: 0, lostResponses: 0 };
  const methods: string[] = []; let releaseProof = () => {}; let releaseCheckpoint = () => {};
  const sourcePolicy = new SourcePolicy({ resolve: async () => ({ addresses: [{ address: "8.8.8.8", family: 4, ttl: 30 }],
    dnssec: "insecure", malwareFilter: "cloudflare" }) });
  const engine: PublicProofEngine = { execute: async (request, execution) => {
    assert.equal(state.settlements, 1);
    state.proofs++;
    if (options.holdProof) await new Promise<void>((resolve, reject) => {
      const abort = () => reject(new ProofExecutionError("proof_cancelled"));
      releaseProof = () => { execution.signal?.removeEventListener("abort", abort); resolve(); };
      execution.signal?.addEventListener("abort", abort, { once: true });
      if (execution.signal?.aborted) abort();
    });
    await execution.onStage?.("verifying", new AbortController().signal);
    // Simulated providers only. Separate funded evidence verifies real Primus/CDP/Base execution.
    const evidence = JSON.parse(readFileSync(new URL("../docs/evidence/primus-public-service.json", import.meta.url), "utf8"));
    return { ...evidence, proof: { ...evidence.proof, request: { ...evidence.proof.request, url: request.targetUrl }, recipient: request.recipient, data: "{}" },
      claims: [{ name: "value", operation: "reveal", value: "READY" }] };
  } };
  const service = createAttestationService({
    observeWebsite: async source => {
      assert.equal(state.settlements, 1); state.websiteChecks++;
      const redirects = source.hostname === "www.okx.com";
      return { url: source.url, hostname: source.hostname, checkedAt: new Date().toISOString(),
        status: redirects ? 302 : source.hostname === "api.bybit.com" ? 403 : 200,
        responseType: redirects ? "redirect" : "webpage", dnssec: "insecure",
        tlsProtocol: "TLSv1.3", redirectHost: redirects ? source.hostname : undefined };
    },
    inspectSource: async source => {
      if (options.denyData && source.url.endsWith("/example-data.json")) throw new SourcePolicyError("source_redirect_rejected", 422,
        { upstreamStatus: 302, recovery: { action: "review_redirect", targetUrl: "https://www.ai-pulse.tech/attestdns/updated-example-data.json" } });
      if (options.denyData) throw new SourcePolicyError("source_access_unavailable", 422,
        { upstreamStatus: 403, recovery: { action: "review_website_report" } });
      if (source.hostname === "www.alphabot.app") throw new SourcePolicyError("source_response_type", 422);
      return { checkedAt: new Date().toISOString(), sourceUrl: source.url, verified: false,
        fields: [{ path: "$.status", label: "Status", type: "text", numeric: false }] };
    },
    store, sourcePolicy, engine, payment: fixturePaymentConfiguration,
    verifyPayment: async () => ({ isValid: true, payer: account.address }),
    settlement: { checkpoint: async () => {
      if (options.holdCheckpoint) await new Promise<void>(resolve => { releaseCheckpoint = resolve; });
      return "1233";
    }, settle: async () => { state.settlements++; return { transaction: "0x" + "a".repeat(64) as `0x${string}` }; },
      reconcile: async () => state.settlements ? { success: true, network: "eip155:8453", payer: account.address.toLowerCase(), amount: "10000", transaction: "0x" + "a".repeat(64) as `0x${string}`, blockNumber: "1234" } : null } });
  const app = createApp({ service, sessions: createWalletSessions(store, "https://ai-pulse.tech"), catalog: { apiVersion, product: productName,
    templates: [], paymentNetworks: ["eip155:8453"], verifierNetworks: ["eip155:8453"], operations: ["reveal", "equals", "gte"], dynamicUrlsAvailable: true } });
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); assert.ok(address && typeof address !== "string");
  const apiOrigin = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: process.platform === "linux" ? ["--no-sandbox"] : [] });
  context.after(async () => { releaseProof(); releaseCheckpoint(); await browser.close(); server.closeAllConnections(); server.close(); });
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(15000);
  await page.exposeFunction("fixtureWalletRequest", async (input: { method: string; params?: any[] }) => {
    methods.push(input.method);
    if (input.method === "eth_accounts") return state.connected ? [account.address] : [];
    if (input.method === "eth_requestAccounts") { state.connected = true; return [account.address]; }
    if (input.method === "eth_chainId") return state.chain;
    if (input.method === "wallet_switchEthereumChain") { state.chain = input.params![0].chainId; return null; }
    if (["wallet_addEthereumChain", "wallet_revokePermissions"].includes(input.method)) return null;
    if (input.method === "eth_getBalance") return "0x" + state.native.toString(16);
    if (input.method === "eth_sendTransaction") { state.fundingTransactions++; return "0x" + "b".repeat(64); }
    if (input.method === "eth_signTypedData_v4") {
      if (state.decline) throw new Error("Wallet signature declined");
      return account.signTypedData(JSON.parse(String(input.params?.[1])));
    }
    if (input.method === "personal_sign") return account.signMessage({ message: hexToString(input.params?.[0] as `0x${string}`) });
    throw new Error("Unsupported fixture wallet method: " + input.method);
  });
  // A string avoids TS transpilation helpers leaking into the isolated page.
  await page.addInitScript({ content: `
    const listeners = new Map();
    let walletChain = '0x2105';
    const emit = (name, value) => (listeners.get(name) || []).forEach(callback => callback(value));
    const wallet = { isOkxWallet: true, request: async input => {
      const result = await window.fixtureWalletRequest(input);
      if (input.method === 'eth_chainId') walletChain = result;
      if (input.method === 'wallet_switchEthereumChain' && walletChain !== input.params[0].chainId) {
        walletChain = input.params[0].chainId; emit('chainChanged', walletChain);
      }
      return result;
    }, on: (name, callback) => listeners.set(name, [...(listeners.get(name) || []), callback]),
      removeListener: (name, callback) => listeners.set(name, (listeners.get(name) || []).filter(item => item !== callback)) };
    window.okxwallet = { ethereum: wallet };
    window.fixtureAccountChanged = value => emit('accountsChanged', [value]);
    window.fixtureChainChanged = value => { walletChain = value; emit('chainChanged', value); };
  ` });
  await page.route("**/attestdns/api/**", async route => {
    const request = route.request(); const url = new URL(request.url());
    const response = await fetch(apiOrigin + url.pathname.replace("/attestdns/api", "") + url.search, {
      method: request.method(), headers: { ...request.headers(), host: new URL(apiOrigin).host }, body: request.postData() ?? undefined });
    const body = await response.text();
    if (state.losePaidResponse && request.headers()["payment-signature"] && response.status === 202) {
      state.losePaidResponse = false; state.lostResponses++; await route.abort("failed"); return;
    }
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body });
  });
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
  await page.route(/https:\/\/(?:mainnet\.base\.org|base-rpc\.publicnode\.com)\/?$/, async route => {
    if (route.request().method() === "OPTIONS") { await route.fulfill({ status: 204, headers: cors }); return; }
    const payload = route.request().postDataJSON(); const answer = (item: any) => ({ jsonrpc: "2.0", id: item.id,
      result: item.method === "eth_chainId" ? "0x2105" : "0x" + (item.method === "eth_getBalance" ? state.native : state.payment).toString(16).padStart(64, "0") });
    await route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify(Array.isArray(payload) ? payload.map(answer) : answer(payload)) });
  });
  await page.route("**/v1/dex/cdp/native-usdc", async route => {
    if (route.request().method() === "OPTIONS") { await route.fulfill({ status: 204, headers: cors }); return; }
    const body = route.request().postDataJSON();
    await route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ network: "base", fromAmount: body.amount,
      toAmount: "50000", minToAmount: "49000", toToken: fixturePaymentConfiguration.asset.address, liquidityAvailable: true,
      transaction: { from: account.address, to: "0x" + "9".repeat(40), data: "0x", value: body.amount, gas: "21000", gasPrice: "1000000" } }) });
  });
  await page.goto(webOrigin + "/attestdns/");
  async function connect() {
    await page.getByRole("button", { name: "Wallet & funding", exact: true }).click();
    await page.getByRole("button", { name: /^OKX Wallet Recommended/ }).click();
    await page.getByText(state.payment >= 10000n ? "Ready to pay" : "Top up USDC", { exact: true }).waitFor();
  }
  const closeDrawer = () => page.getByRole("button", { name: "Close wallet panel", exact: true }).last().click();
  async function review(website?: string) {
    await page.getByLabel("Website or API address", { exact: true }).fill(website ?? "https://www.ai-pulse.tech/attestdns/example-data.json");
    if (!website) await page.getByRole("radio", { name: /^PULSE sample data/ }).check();
    await page.getByRole("button", { name: "Review price →", exact: true }).click();
    await page.getByRole("button", { name: state.payment >= 10000n ? "Pay 0.01 USDC & create report →" : "Fund Base USDC →", exact: true }).waitFor();
  }
  return { page, state, methods, connect, closeDrawer, review, releaseProof: () => releaseProof() };
}
const pay = (page: Page) => page.getByRole("button", { name: "Pay 0.01 USDC & create report →", exact: true }).click();
const ready = (page: Page) => page.getByRole("heading", { name: "Verified data report", exact: true }).waitFor({ timeout: 20000 });

test("browser fixture: zero-ETH Base purchase, declined signing, export, reload, history and wallet isolation", async context => {
  const { page, state, methods, connect, closeDrawer, review } = await fixture(context);
  await connect(); await closeDrawer(); await review();
  state.decline = true; await pay(page); await page.getByRole("alert").waitFor();
  assert.equal(state.proofs, 0); assert.equal(state.settlements, 0);
  state.decline = false; await pay(page); await ready(page);
  const proof = page.getByRole("region", { name: "Primus attestation status" });
  await proof.getByRole("heading", { name: "Primus proof passed the Base verifier", exact: true }).waitFor();
  assert.match((await proof.getByRole("link", { name: /View Primus verifier contract/ }).getAttribute("href")) ?? "",
    /^https:\/\/basescan\.org\/address\/0x[0-9a-f]{40}$/i);
  await page.getByRole("link", { name: /View payment on BaseScan/ }).waitFor();
  const downloadEvent = page.waitForEvent("download"); await page.getByRole("button", { name: "Download Primus proof" }).click();
  const download = await downloadEvent; const file = await download.path(); assert.ok(file);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).payment.amount, "10000");
  const reportDownload = page.waitForEvent("download"); await page.getByRole("button", {name:"Download report",exact:true}).click();
  const reportFile = await (await reportDownload).path(); assert.ok(reportFile); assert.match(readFileSync(reportFile,"utf8"), /## Findings/);
  await page.reload(); await ready(page);
  assert.equal(state.native, 0n); assert.equal(state.proofs, 1); assert.equal(state.settlements, 1); assert.equal(methods.includes("eth_sendTransaction"), false);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: "Open report", exact: true }).click();
  await page.getByRole("article", { name: "Verification report", exact: true }).getByText("READY", { exact: true }).waitFor();
  await page.setViewportSize({ width: 360, height: 800 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  mkdirSync(new URL("../.pulse/qualification/", import.meta.url), { recursive: true });
  await page.screenshot({ path: fileURLToPath(new URL("../.pulse/qualification/browser-fixture-mobile.png", import.meta.url)), fullPage: true });
  await page.evaluate(() => (window as any).fixtureAccountChanged("0x" + "3".repeat(40)));
  await page.getByText("No reports in this wallet’s history yet.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Verified data report", exact: true }).count(), 0);
});

test("browser fixture: report choices follow the entered URL and a paid access refusal reopens from history", async context => {
  const { page, state, methods, connect, closeDrawer, review } = await fixture(context);
  await connect(); await closeDrawer();
  const address = page.getByLabel("Website or API address", { exact: true });
  const reportTypes = page.locator("form.attest-form").getByRole("radio");
  await address.fill("www.okx.com");
  assert.equal(await reportTypes.count(), 0);
  await address.fill("www.okx.com/api/v5/public/time");
  await page.getByRole("radio", { name: /^OKX server time/ }).check();
  assert.equal(await reportTypes.count(), 2);
  assert.equal(await page.getByRole("combobox").count(), 0);
  const okxRequest = page.waitForRequest(request => request.url().endsWith("/attestdns/api/verify") && request.method() === "POST");
  await page.getByRole("button", { name: "Review price →", exact: true }).click();
  const okxQuoteBody = (await okxRequest).postDataJSON();
  assert.equal(okxQuoteBody.targetUrl, "https://www.okx.com/api/v5/public/time");
  assert.equal(okxQuoteBody.parsePath, "$.data[0].ts");
  await page.getByRole("heading", { name: "Confirm your report", exact: true }).waitFor();
  await address.fill("api.bybit.com/v5/system/status");
  assert.equal(await reportTypes.count(), 0);
  assert.equal(await page.getByRole("button", { name: "Pay 0.01 USDC & create report →", exact: true }).count(), 0);
  const bybitRequest = page.waitForRequest(request => request.url().endsWith("/attestdns/api/verify") && request.method() === "POST");
  await review("api.bybit.com/v5/system/status");
  await page.getByText("Direct website check · No Primus attestation", { exact: true }).waitFor();
  const bybitQuoteBody = (await bybitRequest).postDataJSON();
  assert.equal(bybitQuoteBody.targetUrl, "https://api.bybit.com/v5/system/status");
  assert.equal(bybitQuoteBody.reportType, "website");
  assert.equal(bybitQuoteBody.parsePath, undefined);
  assert.equal(state.websiteChecks, 0); assert.equal(state.settlements, 0);
  assert.equal(methods.includes("eth_signTypedData_v4"), false);
  await pay(page);
  await page.getByRole("heading", { name: "Website connection report", exact: true }).waitFor();
  await page.getByText("The server denied access from AttestDNS (HTTP 403).", { exact: true }).first().waitFor();
  await page.getByRole("heading", { name: "No Primus attestation requested", exact: true }).waitFor();
  await page.getByText("Cloudflare’s DNS filter did not block this hostname at the time of the lookup.", { exact: true }).waitFor();
  await page.getByText("Unverified. The resolver did not authenticate the DNS answer with DNSSEC.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Download Primus proof" }).count(), 0);
  assert.equal(state.websiteChecks, 1); assert.equal(state.settlements, 1); assert.equal(state.proofs, 0);
  const event = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download evidence JSON", exact: true }).click();
  const path = await (await event).path(); assert.ok(path);
  const report = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(report.evidence.website.status, 403);
  assert.equal(report.evidence.payment.amount, "10000");
  assert.equal(report.evidence.verification, undefined);
  assert.equal(report.findings.find((item: { key: string }) => item.key === "dns_filter")?.outcome, "observed");
  await page.reload();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: "Open report", exact: true }).click();
  await page.getByRole("heading", { name: "Website connection report", exact: true }).waitFor();
  assert.equal(state.settlements, 1);
});

test("browser fixture: a reviewed redirect keeps the data request and an access denial offers a connection report", async context => {
  const { page, state, methods, connect, closeDrawer } = await fixture(context, { denyData: true });
  await connect(); await closeDrawer();
  const url = "https://www.ai-pulse.tech/attestdns/example-data.json";
  const destination = "https://www.ai-pulse.tech/attestdns/updated-example-data.json";
  await page.getByLabel("Website or API address", { exact: true }).fill(url);
  await page.getByRole("radio", { name: /^PULSE sample data/ }).check();
  await page.getByRole("button", { name: "Review price →", exact: true }).click();
  await page.getByRole("button", { name: "Use redirect address", exact: true }).click();
  assert.equal(await page.locator("#source").inputValue(), destination);
  assert.equal(await page.getByRole("radio", { name: /^PULSE sample data/ }).isChecked(), true);
  const denied = page.waitForResponse(response => response.url().endsWith("/attestdns/api/verify") && response.status() === 422);
  await page.getByRole("button", { name: "Review price →", exact: true }).click();
  const refusal = await denied;
  assert.equal(refusal.request().postDataJSON().targetUrl, destination);
  assert.equal(refusal.request().postDataJSON().parsePath, "$.status");
  const { error } = await refusal.json();
  assert.equal(error.paymentState, "not_requested");
  assert.equal(error.upstreamStatus, 403);
  assert.equal(await refusal.headerValue("PAYMENT-REQUIRED"), null);
  await page.getByRole("button", { name: "Choose connection report", exact: true }).click();
  const request = page.waitForRequest(req => req.url().endsWith("/attestdns/api/verify") && req.method() === "POST");
  await page.getByRole("button", { name: "Review price →", exact: true }).click();
  const body = (await request).postDataJSON();
  assert.equal(body.reportType, "website");
  assert.equal(body.targetUrl, destination);
  await page.getByRole("heading", { name: "Confirm your report", exact: true }).waitFor();
  assert.equal(methods.includes("eth_signTypedData_v4"), false);
  assert.equal(state.settlements, 0);
});

test("browser fixture: cancellation before settlement prevents paid work and survives reload", async context => {
  const { page, state, connect, closeDrawer, review } = await fixture(context, { holdCheckpoint: true });
  await connect(); await closeDrawer(); await review(); await pay(page);
  await page.getByRole("button", { name: "Cancel before payment", exact: true }).click();
  await page.getByRole("heading", { name: "Cancelled before payment", exact: true }).waitFor();
  await page.reload(); await page.getByRole("heading", { name: "Cancelled before payment", exact: true }).waitFor();
  assert.equal(state.proofs, 0); assert.equal(state.settlements, 0); assert.equal(state.fundingTransactions, 0);
});

test("browser fixture: chain changes invalidate review and preserve the draft for Base return", async context => {
  const { page, state, methods, connect, closeDrawer, review } = await fixture(context);
  await connect(); await closeDrawer(); await review();
  const reviewedSource = await page.locator("#source").inputValue();
  state.chain = "0x1"; await page.evaluate(() => (window as any).fixtureChainChanged("0x1"));
  const switchButton = page.getByRole("button", { name: "Switch to Base", exact: true }); await switchButton.waitFor();
  assert.equal(await page.getByRole("button", { name: "Pay 0.01 USDC & create report →", exact: true }).count(), 0);
  assert.equal(await page.locator("#source").inputValue(), reviewedSource);
  await switchButton.click(); await switchButton.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Review price →", exact: true }).click();
  await page.getByRole("button", { name: "Pay 0.01 USDC & create report →", exact: true }).waitFor();
  assert.equal(state.chain, "0x2105"); assert.equal(methods.includes("eth_signTypedData_v4"), false); assert.equal(state.settlements, 0);
});

test("browser fixture: funding keeps the reviewed source and waits for a confirmed balance", async context => {
  const { page, state, connect, closeDrawer, review } = await fixture(context, { payment: 0n });
  await connect(); await closeDrawer(); await review();
  const reviewedSource = await page.locator("#source").inputValue();
  await page.getByRole("button", { name: "Fund Base USDC →", exact: true }).click();
  await page.getByRole("textbox", { name: "ETH swap amount", exact: true }).fill("0.00001");
  await page.getByRole("button", { name: "Get live native-USDC quote", exact: true }).click();
  await page.getByRole("button", { name: "Review & swap in wallet", exact: true }).click();
  await page.getByText("Transaction submitted", { exact: false }).waitFor();
  assert.equal(state.fundingTransactions, 1); assert.equal(state.settlements, 0);
  await page.getByText("Top up USDC", { exact: true }).waitFor();
  state.payment = 50000n; await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByText("Ready to pay", { exact: true }).waitFor(); await closeDrawer();
  assert.equal(await page.locator("#source").inputValue(), reviewedSource);
  await pay(page); await ready(page); assert.equal(state.proofs, 1); assert.equal(state.settlements, 1);
});

test("browser fixture: a lost paid response recovers the original pending job without another signature", async context => {
  const { page, state, methods, connect, closeDrawer, review, releaseProof } = await fixture(context, { holdProof: true, losePaidResponse: true });
  await connect(); await closeDrawer(); await review(); await pay(page);
  await page.getByRole("heading", { name: "Reading the provider with Primus", exact: true }).waitFor();
  await page.reload(); await page.getByRole("heading", { name: "Reading the provider with Primus", exact: true }).waitFor();
  await page.getByRole("button", { name: "Resume / refresh", exact: true }).click();
  assert.equal(state.proofs, 1); assert.equal(state.settlements, 1); assert.equal(state.lostResponses, 1);
  releaseProof(); await ready(page);
  assert.equal(state.settlements, 1); assert.equal(methods.filter(method => method === "eth_signTypedData_v4").length, 1);
});
