import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hexToString } from "viem";
import { createApp } from "../src/server/app.js";
import { createAttestationService } from "../src/server/attestationService.js";
import { createMemoryJournal } from "../src/server/journalStore.js";
import { createWalletSessions } from "../src/server/walletSession.js";
import { SourcePolicy } from "../src/server/sourcePolicy.js";
import { fixturePaymentConfiguration } from "../src/testing/basePaymentFixture.js";
import { apiVersion, productName } from "../src/shared/contracts.js";
import type { PublicProofEngine } from "../src/server/publicProofEngine.js";

const chrome = [process.env.ATTESTDNS_TEST_CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(value => value && existsSync(value));
const webOrigin = process.env.ATTESTDNS_TEST_WEB_ORIGIN ?? "http://127.0.0.1:5182";

test("browser fixture: Base purchase, receipt export, reload, private history and wallet isolation", async context => {
  assert.ok(chrome, "Install Chrome or set ATTESTDNS_TEST_CHROME. No automatic browser download is performed.");
  const account = privateKeyToAccount(generatePrivateKey()); const store = createMemoryJournal();
  const sourcePolicy = new SourcePolicy({ resolve: async () => ({ addresses: [{ address: "8.8.8.8", family: 4, ttl: 30 }], dnssec: "insecure" }) });
  let proofs = 0; let settlements = 0; const methods: string[] = []; let connected = false; let decline = false;
  const engine: PublicProofEngine = { execute: async (request, execution) => {
    proofs++; await execution.onStage?.("verifying", new AbortController().signal);
    // Deliberately simulated proof provider: the separate funded acceptance verifies real Primus evidence.
    const evidence = JSON.parse(readFileSync(new URL("../docs/evidence/primus-public-service.json", import.meta.url), "utf8"));
    return { ...evidence, proof: { ...evidence.proof, recipient: request.recipient, data: "{}" }, claims: [{ name: "status", operation: "equals", assertion: "satisfied" }] };
  } };
  const service = createAttestationService({ store, sourcePolicy, engine, payment: fixturePaymentConfiguration,
    verifyPayment: async () => ({ isValid: true, payer: account.address }),
    settlement: { settle: async () => { settlements++; return { transaction: "0x" + "a".repeat(64) as `0x${string}` }; },
      reconcile: async () => settlements ? { success: true, network: "eip155:8453", payer: account.address.toLowerCase(), amount: "10000", transaction: "0x" + "a".repeat(64) as `0x${string}`, blockNumber: "1234" } : null } });
  const app = createApp({ service, sessions: createWalletSessions(store, "https://ai-pulse.tech"), catalog: { apiVersion, product: productName,
    templates: [], paymentNetworks: ["eip155:8453"], verifierNetworks: ["eip155:8453"], operations: ["reveal", "equals", "gte"], dynamicUrlsAvailable: true } });
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); if (!address || typeof address === "string") throw new Error();
  const apiOrigin = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: process.platform === "linux" ? ["--no-sandbox"] : [] });
  context.after(async () => { await browser.close(); server.closeAllConnections(); server.close(); });
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 }, reducedMotion: "reduce" });
  await page.exposeFunction("fixtureWalletRequest", async (input: { method: string; params?: unknown[] }) => {
    methods.push(input.method);
    if (input.method === "eth_accounts") return connected ? [account.address] : [];
    if (input.method === "eth_requestAccounts") { connected = true; return [account.address]; }
    if (input.method === "eth_chainId") return "0x2105";
    if (["wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_revokePermissions"].includes(input.method)) return null;
    if (input.method === "eth_signTypedData_v4") {
      if (decline) throw new Error("Wallet signature declined");
      const typed = JSON.parse(String(input.params?.[1])); return account.signTypedData(typed);
    }
    if (input.method === "personal_sign") return account.signMessage({ message: hexToString(input.params?.[0] as `0x${string}`) });
    throw new Error("Unsupported fixture wallet method: " + input.method);
  });
  await page.addInitScript({ content: `
    const listeners = new Map();
    const wallet = { isOkxWallet: true, request: input => window.fixtureWalletRequest(input),
      on: (name, callback) => listeners.set(name, [...(listeners.get(name) || []), callback]),
      removeListener: (name, callback) => listeners.set(name, (listeners.get(name) || []).filter(item => item !== callback)) };
    window.okxwallet = { ethereum: wallet };
    window.fixtureAccountChanged = value => (listeners.get('accountsChanged') || []).forEach(callback => callback([value]));
  ` });
  await page.route("**/attestdns/api/**", async route => {
    const request = route.request(); const url = new URL(request.url());
    const response = await fetch(apiOrigin + url.pathname.replace("/attestdns/api", "") + url.search, {
      method: request.method(), headers: { ...request.headers(), host: new URL(apiOrigin).host }, body: request.postData() ?? undefined });
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
  });
  await page.route(/https:\/\/(?:mainnet\.base\.org|base-rpc\.publicnode\.com)\/?$/, async route => {
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
    if (route.request().method() === "OPTIONS") { await route.fulfill({ status: 204, headers }); return; }
    const payload = route.request().postDataJSON(); const answer = (item: any) => ({ jsonrpc: "2.0", id: item.id,
      result: item.method === "eth_chainId" ? "0x2105" : item.method === "eth_getBalance" ? "0x0" : "0x" + (1_000_000n).toString(16).padStart(64, "0") });
    await route.fulfill({ headers, contentType: "application/json", body: JSON.stringify(Array.isArray(payload) ? payload.map(answer) : answer(payload)) });
  });
  await page.goto(webOrigin + "/attestdns/");
  await page.getByRole("button", { name: "Wallet & funding", exact: true }).click();
  await page.getByRole("button", { name: /^OKX Wallet Recommended/ }).click();
  await page.getByText("Ready to pay", { exact: true }).waitFor({ timeout: 12000 }).catch(async error => {
    console.log(JSON.stringify({ fixtureWalletMethods: methods, visibleState: (await page.locator("body").innerText()).slice(-2200) })); throw error;
  });
  await page.getByRole("button", { name: "Close wallet panel", exact: true }).last().click();
  await page.getByRole("button", { name: "Try the public example", exact: true }).click();
  await page.getByRole("button", { name: "Review source & fee →", exact: true }).click();
  await page.getByRole("button", { name: "Pay & verify →", exact: true }).waitFor();
  decline = true; await page.getByRole("button", { name: "Pay & verify →", exact: true }).click();
  await page.getByRole("alert").waitFor(); assert.equal(proofs, 0); assert.equal(settlements, 0);
  decline = false; await page.getByRole("button", { name: "Pay & verify →", exact: true }).click();
  await page.getByRole("heading", { name: "Attestation ready", exact: true }).waitFor({ timeout: 20_000 });
  const downloadEvent = page.waitForEvent("download"); await page.getByRole("button", { name: "Download receipt JSON ↓" }).click(); const download = await downloadEvent;
  const file = await download.path(); assert.ok(file); assert.equal(JSON.parse(readFileSync(file, "utf8")).payment.amount, "10000");
  assert.equal(proofs, 1); assert.equal(settlements, 1); assert.equal(methods.includes("eth_sendTransaction"), false);
  await page.reload(); await page.getByRole("heading", { name: "Attestation ready", exact: true }).waitFor({ timeout: 20_000 });
  assert.equal(proofs, 1); assert.equal(settlements, 1);
  await page.getByRole("button", { name: "History", exact: true }).click(); await page.getByRole("button", { name: "Open receipt", exact: true }).waitFor();
  await page.setViewportSize({ width: 360, height: 800 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  mkdirSync(new URL("../.pulse/qualification/", import.meta.url), { recursive: true }); await page.screenshot({ path: new URL("../.pulse/qualification/browser-fixture-mobile.png", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"), fullPage: true });
  await page.evaluate(() => (window as any).fixtureAccountChanged("0x" + "3".repeat(40)));
  await page.getByText("No attestations in this wallet's history yet.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Attestation ready", exact: true }).count(), 0);
});
