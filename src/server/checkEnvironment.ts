import { loadProductEnvironment, readPrimusCredentials } from "./config.js";

try {
  const values = loadProductEnvironment();
  const credentials = readPrimusCredentials(values);
  console.info(JSON.stringify({
    PRIMUS_APP_ID_ATTESTDNS: values.PRIMUS_APP_ID_ATTESTDNS?.trim() ? "present" : "missing",
    PRIMUS_APP_SECRET_ATTESTDNS: values.PRIMUS_APP_SECRET_ATTESTDNS?.trim() ? "present" : "missing",
    format: credentials ? "valid" : "not_configured",
  }));
  if (!credentials) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : "AttestDNS configuration is invalid.");
  process.exitCode = 1;
}
