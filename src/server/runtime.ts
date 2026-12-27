import { apiVersion, productName } from "../shared/contracts.js";
import { createApp } from "./app.js";
import { readConfiguration } from "./config.js";
import { SourcePolicy } from "./sourcePolicy.js";
import { createRedisJournal } from "./journalStore.js";
import { createPublicProofEngine } from "./publicProofEngine.js";
import { createDomainVerifier } from "./domainEvidence.js";
import { createAttestationService } from "./attestationService.js";
import { createCdpAuthorizationVerifier } from "./cdpAuthorizationVerifier.js";
import { createBaseSettlement } from "./baseSettlement.js";
import { createWalletSessions } from "./walletSession.js";
import { probeBasePaymentProvider } from "./paymentReadiness.js";
import { createSourceInspector } from "./sourcePreview.js";

export async function createRuntime(configuration = readConfiguration(), options: { background?: (work: Promise<unknown>) => void } = {}) {
  if (!configuration.primus || !configuration.basePayment || !configuration.storage || !configuration.verifiers.some(item => item.network === "base")) return createApp();
  const readiness = await probeBasePaymentProvider(configuration.basePayment);
  if (!readiness.checksPass) throw new Error("Base payment provider readiness failed.");
  const store = createRedisJournal(configuration.storage.url, configuration.storage.token);
  await store.stats();
  const sourcePolicy = new SourcePolicy();
  const engine = createPublicProofEngine({ credentials: configuration.primus, verifiers: configuration.verifiers, sourcePolicy });
  const inspector = createSourceInspector();
  const service = createAttestationService({ store, engine, sourcePolicy, inspectSource: inspector, observeWebsite: inspector.observe,
    verifyDomain: createDomainVerifier(engine, sourcePolicy), payment: configuration.basePayment,
    verifyPayment: createCdpAuthorizationVerifier(configuration.basePayment), settlement: createBaseSettlement(configuration.basePayment) });
  const sessions = createWalletSessions(store, configuration.basePayment.publicOrigin);
  return createApp({ service, sessions, sourcePolicy, ...options, origin: configuration.basePayment.publicOrigin, catalog: {
    apiVersion, product: productName, templates: [], paymentNetworks: ["eip155:8453"], verifierNetworks: ["eip155:8453"],
    operations: ["reveal", "equals", "gte"], dynamicUrlsAvailable: true,
  } });
}
