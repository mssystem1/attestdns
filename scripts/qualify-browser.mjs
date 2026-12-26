import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { parseEnv } from "node:util";
import { chromium } from "playwright-core";
import { createPublicClient, createWalletClient, http, hexToString, parseAbi } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { loadProductEnvironment, readConfiguration } from "../dist/server/config.js";
import { verifySdkSignature } from "../dist/server/proofPolicy.js";
import { verifyThroughPrimusContract } from "../dist/server/primusVerifier.js";

// Operator acceptance only. Keys stay in this Node process, outside the page and Vercel.
const artifacts = new URL("../.pulse/qualification/", import.meta.url);
const recoveryFile = new URL("browser-live-recovery.json", artifacts);
const fundingFile = new URL("browser-live-funding.json", artifacts);
let stage = "preflight";
async function main() {
  assert.ok(process.argv.includes("--spend"), "Explicit --spend is required for real funds");
  const resume = process.argv.includes("--resume");
  assert.ok(resume || !existsSync(recoveryFile), "Use --resume for the existing browser purchase");
  assert.ok(resume || !process.argv.includes("--funding") || !existsSync(fundingFile), "Reconcile the recorded funding attempt before another swap");
  const environment = parseEnv(readFileSync(new URL("../../../.env", import.meta.url), "utf8"));
  const account = privateKeyToAccount(environment.TEST_WALLET_PRIVATE_KEY);
  assert.equal(account.address.toLowerCase(), environment.TEST_WALLET_ADDRESS.toLowerCase());
  const configuration = readConfiguration({ ...loadProductEnvironment(), ATTESTDNS_ENABLED_NETWORKS: "base",
    ATTESTDNS_PAY_TO_ADDRESS: environment.ATTESTDNS_PAY_TO_ADDRESS || environment.PAY_TO_ADDRESS });
  assert.equal(configuration.basePayment?.amount, "10000");
  const transport = http(configuration.basePayment.rpcUrls[0], { retryCount: 0, timeout: 15000 });
  const client = createPublicClient({ chain: base, transport });
  const wallet = createWalletClient({ chain: base, account, transport });
  const asset = configuration.basePayment.asset.address;
  const balances = async () => ({ eth: (await client.getBalance({ address: account.address })).toString(),
    usdc: (await client.readContract({ address: asset, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]),
      functionName: "balanceOf", args: [account.address] })).toString(), nonce: await client.getTransactionCount({ address: account.address }) });
  mkdirSync(artifacts, { recursive: true });
  let connected = resume; let quote; let approvedSwap; let funding; let before; let swapSubmitted = false;
  const fundingOrigin = new URL(process.env.ATTESTDNS_TEST_FUNDING_API_ORIGIN ?? "https://pulse-api-production-7aae.up.railway.app").origin;
  assert.equal(new URL(fundingOrigin).protocol, "https:");
  const methods = []; let paymentSignatureCount = 0;
  const chrome = process.env.ATTESTDNS_TEST_CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
  assert.ok(existsSync(chrome));
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(20000);
  const mark = value => { stage = value; console.log(JSON.stringify({ stage })); };
  try {
    await page.exposeBinding("acceptanceWalletRequest", async ({ frame }, input) => {
      assert.ok(["https://ai-pulse.tech", "https://www.ai-pulse.tech"].includes(new URL(frame.url()).origin));
      methods.push(input.method);
      if (input.method === "eth_accounts") return connected ? [account.address] : [];
      if (input.method === "eth_requestAccounts") { connected = true; return [account.address]; }
      if (input.method === "eth_chainId") return "0x2105";
      if (input.method === "wallet_switchEthereumChain") { assert.equal(Number(input.params[0].chainId), 8453); return null; }
      if (input.method === "wallet_revokePermissions") return null;
      if (input.method === "eth_signTypedData_v4") {
        const typed = JSON.parse(input.params[1]); const message = typed.message;
        assert.equal(Number(typed.domain.chainId), 8453);
        assert.equal(typed.domain.verifyingContract.toLowerCase(), asset.toLowerCase());
        assert.ok(["TransferWithAuthorization", "ReceiveWithAuthorization"].includes(typed.primaryType));
        assert.equal(message.from.toLowerCase(), account.address.toLowerCase());
        assert.equal(message.to.toLowerCase(), configuration.basePayment.payTo.toLowerCase());
        assert.equal(BigInt(message.value), 10000n); assert.equal(paymentSignatureCount++, 0);
        assert.ok(Number(message.validBefore) <= Date.now() / 1000 + 600);
        return account.signTypedData(typed);
      }
      if (input.method === "personal_sign") {
        const message = hexToString(input.params[0]);
        assert.ok(message.startsWith("AttestDNS by PULSE x402 \u2014 private history access\n"));
        assert.ok(message.includes("\nWallet: " + account.address.toLowerCase() + "\nOrigin: https://ai-pulse.tech\n"));
        return account.signMessage({ message });
      }
      if (input.method === "eth_sendTransaction") {
        assert.ok(process.argv.includes("--funding") && approvedSwap && !funding && !swapSubmitted);
        const transaction = input.params[0]; const expected = approvedSwap.transaction;
        assert.equal(transaction.from.toLowerCase(), account.address.toLowerCase());
        assert.equal(transaction.to.toLowerCase(), expected.to.toLowerCase());
        assert.equal(transaction.data, expected.data);
        assert.equal(BigInt(transaction.value), 10000000000000n);
        assert.equal(BigInt(transaction.value), BigInt(expected.value));
        assert.ok(BigInt(transaction.gas) * BigInt(transaction.gasPrice) <= 20000000000000n);
        swapSubmitted = true;
        writeFileSync(fundingFile, JSON.stringify({ status: "submitting", buyerNonce: await client.getTransactionCount({ address: account.address }), principalETH: "0.00001" }));
        const hash = await wallet.sendTransaction({ to: transaction.to, data: transaction.data, value: BigInt(transaction.value),
          gas: BigInt(transaction.gas), gasPrice: BigInt(transaction.gasPrice), type: "legacy" });
        funding = { transaction: hash, principalETH: "0.00001" };
        writeFileSync(fundingFile, JSON.stringify(funding));
        return hash;
      }
      assert.match(input.method, /^eth_(?:getBalance|estimateGas|gasPrice|call|getCode|getTransactionCount|getTransactionReceipt|blockNumber|maxPriorityFeePerGas)$/);
      return client.request(input);
    });
    await page.addInitScript({ content: `
      const listeners = new Map();
      const provider = { isOkxWallet: true, request: input => window.acceptanceWalletRequest(input),
        on: (name, listener) => listeners.set(name, [...(listeners.get(name) || []), listener]),
        removeListener: (name, listener) => listeners.set(name, (listeners.get(name) || []).filter(item => item !== listener)) };
      window.okxwallet = { ethereum: provider };
    ` });
    if (resume) {
      const saved = JSON.parse(readFileSync(recoveryFile, "utf8")); before = saved.before; funding = saved.funding;
      await page.addInitScript({ content: `sessionStorage.setItem(${JSON.stringify("attestdns:recovery:" + account.address.toLowerCase())}, ${JSON.stringify(JSON.stringify({ id: saved.id, token: saved.token }))});` });
    }
    page.on("response", async response => {
      try {
        const url = new URL(response.url());
        if (url.origin === fundingOrigin && url.pathname === "/v1/dex/cdp/native-usdc" && response.status() === 200) {
          const candidate = await response.json();
          assert.equal(candidate.network, "base"); assert.equal(candidate.fromAmount, "10000000000000");
          assert.equal(candidate.toToken.toLowerCase(), asset.toLowerCase()); assert.equal(candidate.liquidityAvailable, true);
          approvedSwap = candidate;
        }
        if (url.pathname === "/attestdns/api/verify" && response.status() === 402) quote = await response.json();
      } catch { /* An unusable quote cannot authorize the Node wallet. */ }
    });
    page.on("request", request => {
      if (new URL(request.url()).pathname !== "/attestdns/api/verify" || !request.headers()["payment-signature"]) return;
      assert.ok(quote?.quote?.jobId && before);
      writeFileSync(recoveryFile, JSON.stringify({ id: quote.quote.jobId, token: request.headers()["pulse-recovery-token"], before, funding }));
    });
    mark("open_public_route");
    await page.goto("https://ai-pulse.tech/attestdns/", { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.getByRole("heading", { name: "What do you want to prove?", exact: true }).waitFor();
    if (!resume) {
      mark("connect_wallet");
      await page.getByRole("button", { name: "Wallet & funding", exact: true }).click();
      await page.getByRole("button", { name: /^OKX Wallet Recommended/ }).click();
      await page.getByText("Ready to pay", { exact: true }).waitFor();
      if (process.argv.includes("--funding")) {
        mark("live_funding_quote");
        const initial = await balances();
        await page.getByRole("textbox", { name: "ETH swap amount", exact: true }).fill("0.00001");
        await page.getByRole("button", { name: "Get live native-USDC quote", exact: true }).click();
        await page.getByRole("button", { name: "Review & swap in wallet", exact: true }).waitFor();
        mark("live_funding_swap");
        await page.getByRole("button", { name: "Review & swap in wallet", exact: true }).click();
        await page.getByText("Transaction submitted", { exact: false }).waitFor({ timeout: 45000 });
        assert.ok(funding);
        const mined = await client.waitForTransactionReceipt({ hash: funding.transaction, timeout: 60000 });
        assert.equal(mined.status, "success");
        const funded = await balances(); assert.ok(BigInt(funded.usdc) > BigInt(initial.usdc));
        assert.equal(funded.nonce, initial.nonce + 1);
        funding = { ...funding, blockNumber: mined.blockNumber.toString(), gasUsed: mined.gasUsed.toString(),
          usdcReceivedAtomic: (BigInt(funded.usdc) - BigInt(initial.usdc)).toString(), confirmed: true };
        writeFileSync(fundingFile, JSON.stringify(funding, null, 2));
        await page.getByRole("button", { name: "Refresh", exact: true }).click();
        await page.getByText("Ready to pay", { exact: true }).waitFor();
      }
      await page.getByRole("button", { name: "Close wallet panel", exact: true }).last().click();
      await page.getByLabel("Website or API address", { exact: true }).fill("https://www.githubstatus.com/api/v2/status.json");
      await page.getByRole("radio", { name: /^GitHub service status/ }).check();
      mark("review_source_and_fee");
      const quoteResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/attestdns/api/verify" && response.status() === 402);
      await page.getByRole("button", { name: "Review price \u2192", exact: true }).click();
      quote = await (await quoteResponse).json();
      const pay = page.getByRole("button", { name: "Pay 0.01 USDC & create report \u2192", exact: true }); await pay.waitFor();
      assert.equal(quote?.accepts?.[0]?.amount, "10000");
      before = await balances(); mark("authorize_payment"); await pay.click();
    }
    mark("await_original_receipt");
    await page.getByRole("heading", { name: "Verified data report", exact: true }).waitFor({ timeout: 200000 });
    const downloadEvent = page.waitForEvent("download"); await page.getByRole("button", { name: "Download Primus proof", exact: true }).click();
    const download = await downloadEvent; const receipt = JSON.parse(readFileSync(await download.path(), "utf8"));
    assert.equal(receipt.payment.amount, "10000"); assert.equal(await verifySdkSignature(receipt.proof), true);
    const verification = await verifyThroughPrimusContract(configuration.verifiers.find(item => item.network === "base"), receipt.proof);
    const after = await balances(); assert.equal(after.eth, before.eth); assert.equal(after.nonce, before.nonce);
    assert.equal(BigInt(before.usdc) - BigInt(after.usdc), 10000n);
    mark("reload_and_private_history"); await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Verified data report", exact: true }).waitFor();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.getByRole("button", { name: "Open report", exact: true }).first().waitFor();
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: new URL("browser-live-mobile.png", artifacts).pathname.replace(/^\/(\w:)/, "$1"), fullPage: true });
    const result = { receipt, verification, funding, feeUSDC: "0.01", sdkSignatureValid: true,
      buyerPaymentTransactions: 0, buyerETHUnchangedDuringPayment: true, privateHistory: true, reloadRecovery: true,
      mobileNoHorizontalOverflow: true, completedAt: new Date().toISOString() };
    writeFileSync(new URL("browser-live.json", artifacts), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ status: "passed", jobId: receipt.id, payment: receipt.payment.transaction, funding: funding?.transaction, buyerPaymentTransactions: 0 }));
  } catch (error) {
    await page.screenshot({ path: new URL("browser-live-failure.png", artifacts).pathname.replace(/^\/(\w:)/, "$1"), fullPage: true }).catch(() => {});
    throw error;
  } finally { await browser.close(); }
}
main().catch(error => { console.error(JSON.stringify({ status: "failed", stage, code: error.name })); process.exitCode = 1; });
