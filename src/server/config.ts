import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { z } from "zod";
import { readVerifierConfiguration, verifierEnvironmentNames } from "./verifierConfig.js";
import { paymentEnvironmentNames, readBasePaymentConfiguration, readBnbPaymentConfiguration } from "./paymentConfig.js";

const primusNames = ["PRIMUS_APP_ID_ATTESTDNS", "PRIMUS_APP_SECRET_ATTESTDNS"] as const;
const productNames = [...primusNames, "ATTESTDNS_PORT", "ATTESTDNS_HOST", "KV_REST_API_URL", "KV_REST_API_TOKEN", ...verifierEnvironmentNames, ...paymentEnvironmentNames] as const;
export type ProductEnvironment = Partial<Record<typeof productNames[number], string>>;
export interface PrimusCredentials { appId: string; appSecret: string }

/** Load only the explicit AttestDNS configuration allowlist. Other PULSE Primus projects are never loaded. */
export function loadProductEnvironment(environment: NodeJS.ProcessEnv = process.env): ProductEnvironment {
  const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const workspaceRoot = resolve(appRoot, "../..");
  const files: string[] = [];
  if (existsSync(join(workspaceRoot, "apps", "web", "package.json")) &&
    existsSync(join(workspaceRoot, "apps", "attestdns", "package.json"))) {
    files.push(join(workspaceRoot, ".env"));
  }
  files.push(join(appRoot, ".env"));
  const values: ProductEnvironment = {};
  for (const file of files) {
    if (!existsSync(file)) continue;
    const parsed = parseEnv(readFileSync(file, "utf8")) as Record<string, string>;
    for (const name of productNames) if (parsed[name] !== undefined) values[name] = parsed[name];
  }
  for (const name of productNames) if (environment[name] !== undefined) values[name] = environment[name];
  return values;
}

export function readPrimusCredentials(environment: ProductEnvironment): PrimusCredentials | undefined {
  const appId = environment.PRIMUS_APP_ID_ATTESTDNS?.trim();
  const appSecret = environment.PRIMUS_APP_SECRET_ATTESTDNS?.trim();
  if (!appId && !appSecret) return undefined;
  if (!appId || !appSecret) throw new Error("Configure both PRIMUS_APP_ID_ATTESTDNS and PRIMUS_APP_SECRET_ATTESTDNS.");
  if (!z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/).safeParse(appId).success) {
    throw new Error("PRIMUS_APP_ID_ATTESTDNS has an unsupported format.");
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(appSecret) || /^0x0{64}$/.test(appSecret)) {
    throw new Error("PRIMUS_APP_SECRET_ATTESTDNS must be a nonzero 32-byte hexadecimal signing key.");
  }
  return { appId, appSecret };
}

export function readConfiguration(environment = loadProductEnvironment()) {
  const port = Number(environment.ATTESTDNS_PORT ?? 4200);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("ATTESTDNS_PORT must be a valid TCP port.");
  return { port, host: environment.ATTESTDNS_HOST ?? "127.0.0.1", primus: readPrimusCredentials(environment),
    verifiers: readVerifierConfiguration(environment), basePayment: readBasePaymentConfiguration(environment),
    bnbPayment: readBnbPaymentConfiguration(environment),
    storage: environment.KV_REST_API_URL && environment.KV_REST_API_TOKEN ? { url: environment.KV_REST_API_URL, token: environment.KV_REST_API_TOKEN } : undefined };
}
