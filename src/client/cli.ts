import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { formatUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createBuyerClient } from "./buyer.js";
import { createFileBuyerJournal } from "./journal.js";
import { BuyerError } from "./contracts.js";
import { verifyRequestSchema } from "../shared/contracts.js";
import { reportMarkdown } from "../shared/report.js";

const help = `AttestDNS buyer (Node 22)
  npm run buyer -- --request request.json --journal .pulse/buyer.json --spend
  npm run buyer -- --journal .pulse/buyer.json --resume
Options: --env-file FILE, --output FILE, --report-output FILE, --max-usdc PRICE, --api-base HTTPS_URL, --pay-to ADDRESS
Buyer environment: BUYER_EVM_PRIVATE_KEY, ATTESTDNS_BUYER_PAY_TO_ADDRESS,
  ATTESTDNS_BUYER_MAX_PRICE_USDC (default 0.05), ATTESTDNS_BUYER_API_BASE_URL,
  BASE_RPC_URL, BASE_RPC_FALLBACK_URL.
New purchases require --spend. Resume uses the private journal and needs no signing key.
No Primus, facilitator or server-storage secrets are used. Keep buyer keys out of Vercel.`;
const buyerNames = ["BUYER_EVM_PRIVATE_KEY", "ATTESTDNS_BUYER_PAY_TO_ADDRESS", "ATTESTDNS_BUYER_MAX_PRICE_USDC",
  "ATTESTDNS_BUYER_API_BASE_URL", "BASE_RPC_URL", "BASE_RPC_FALLBACK_URL"] as const;

export async function runBuyerCli(args = process.argv.slice(2), environment = process.env) {
  if (args.includes("--help")) { console.log(help); return; }
  const options = new Map<string, string>(); const flags = new Set<string>();
  const values = new Set(["--request", "--journal", "--env-file", "--output", "--report-output", "--max-usdc", "--api-base", "--pay-to"]);
  for (let index = 0; index < args.length; index++) {
    const key = args[index]!;
    if (values.has(key) && args[index + 1] && !args[index + 1]!.startsWith("--") && !options.has(key)) options.set(key, args[++index]!);
    else if (["--resume", "--spend"].includes(key) && !flags.has(key)) flags.add(key);
    else throw new BuyerError("buyer_configuration_invalid");
  }
  const selected: Partial<Record<typeof buyerNames[number], string>> = {};
  if (options.has("--env-file")) {
    const parsed = parseEnv(await readFile(resolve(options.get("--env-file")!), "utf8")) as Record<string, string>;
    for (const name of buyerNames) if (parsed[name] !== undefined) selected[name] = parsed[name];
  }
  for (const name of buyerNames) if (environment[name] !== undefined) selected[name] = environment[name];
  if (!flags.has("--resume") && (!flags.has("--spend") || !options.has("--request"))) throw new BuyerError("buyer_configuration_invalid");
  const journal = createFileBuyerJournal(options.get("--journal") ?? ".pulse/buyer-state.json");
  const saved = await journal.load();
  // Resume intentionally never loads a signer, even when the environment contains one.
  const signer = flags.has("--resume") ? undefined : (() => {
    const key = selected.BUYER_EVM_PRIVATE_KEY;
    if (!key || !/^0x[a-fA-F0-9]{64}$/.test(key)) throw new BuyerError("buyer_signer_required");
    try { return privateKeyToAccount(key as `0x${string}`); } catch { throw new BuyerError("buyer_signer_required"); }
  })();
  const expectedPayTo = options.get("--pay-to") ?? selected.ATTESTDNS_BUYER_PAY_TO_ADDRESS ?? saved?.expectedPayTo;
  if (!expectedPayTo) throw new BuyerError("buyer_configuration_invalid");
  const rpcUrls = [selected.BASE_RPC_URL, selected.BASE_RPC_FALLBACK_URL].filter((value): value is string => Boolean(value));
  const client = createBuyerClient({ journal, expectedPayTo, signer,
    apiBase: options.get("--api-base") ?? selected.ATTESTDNS_BUYER_API_BASE_URL ?? saved?.apiBase,
    maxPriceUSDC: options.get("--max-usdc") ?? selected.ATTESTDNS_BUYER_MAX_PRICE_USDC ?? (saved ? formatUnits(BigInt(saved.maxAmount), 6) : undefined),
    rpcUrls: rpcUrls.length ? rpcUrls : undefined,
    onStage: (jobId, stage) => console.error(JSON.stringify({ jobId, stage })),
  });
  const result = flags.has("--resume") ? await client.resume() : await client.purchase(verifyRequestSchema.parse({
    recipient: signer!.address, ...JSON.parse(await readFile(resolve(options.get("--request")!), "utf8")),
  }));
  if (options.has("--output")) await writeFile(resolve(options.get("--output")!), JSON.stringify(result.receipt ?? result.report, null, 2), { flag: "wx", mode: 0o600 });
  if (options.has("--report-output")) {
    const file = resolve(options.get("--report-output")!);
    const contents = file.toLowerCase().endsWith(".json") ? JSON.stringify(result.report, null, 2) : reportMarkdown(result.report);
    await writeFile(file, contents, { flag: "wx", mode: 0o600 });
  }
  const { payment } = result.report.evidence;
  const proof = "sdkSignatureValid" in result.verification ? result.verification : undefined;
  console.log(JSON.stringify({ jobId: result.report.id, status: "completed", reportStatus: result.report.status, feeUSDC: formatUnits(BigInt(payment.amount), 6),
    paymentTransaction: payment.transaction, sdkSignatureValid: proof?.sdkSignatureValid,
    paymentVerified: result.verification.paymentVerified, verifier: proof?.verification.verifier,
    verificationBlock: proof?.verification.blockNumber }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBuyerCli().catch(error => {
    const buyerError = error instanceof BuyerError ? error : undefined;
    console.error(JSON.stringify({ status: "failed", code: buyerError?.code ?? "buyer_configuration_invalid", quoteFailure: buyerError?.quoteFailure }));
    process.exitCode = 1;
  });
}
