import { apiVersion, productName } from "../shared/contracts.js";
import { createApp } from "./app.js";
import { readConfiguration } from "./config.js";
import { SourcePolicy } from "./sourcePolicy.js";
import { createRedisJournal } from "./journalStore.js";
import { createPublicProofEngine } from "./publicProofEngine.js";
import { createDomainVerifier } from "./domainEvidence.js";
import { createAttestationService } from "./attestationService.js";
import { createCdpAuthorizationVerifier, createFacilitatorAuthorizationVerifier } from "./cdpAuthorizationVerifier.js";
import { createBaseSettlement } from "./baseSettlement.js";
import { createBnbSettlement } from "./bnbSettlement.js";
import { createWalletSessions } from "./walletSession.js";
import { probeBasePaymentProvider } from "./paymentReadiness.js";
import { createSourceInspector } from "./sourcePreview.js";

export async function createRuntime(configuration = readConfiguration(), options: { background?: (work: Promise<unknown>) => void } = {}) {
  const { primus, basePayment, bnbPayment, storage } = configuration;
  const origin = basePayment?.publicOrigin ?? bnbPayment?.publicOrigin;
  if (!primus || !origin || !storage || !configuration.verifiers.some(item => item.network === "base")) return createApp();
  if (basePayment && !(await probeBasePaymentProvider(basePayment)).checksPass) throw new Error("Base payment provider readiness failed.");
  const store = createRedisJournal(storage.url, storage.token);
  await store.stats();
  const sourcePolicy = new SourcePolicy();
  const engine = createPublicProofEngine({ credentials: primus, verifiers: configuration.verifiers, sourcePolicy });
  const inspector = createSourceInspector();
  const shared = { engine, sourcePolicy, inspectSource: inspector, observeWebsite: inspector.observe,
    verifyDomain: createDomainVerifier(engine, sourcePolicy) };
  const service = basePayment && createAttestationService({ ...shared, store, payment: basePayment,
    verifyPayment: createCdpAuthorizationVerifier(basePayment), settlement: createBaseSettlement(basePayment) });
  const bnbService = bnbPayment && createAttestationService({ ...shared, payment: bnbPayment,
    store: createRedisJournal(storage.url, storage.token, { namespace: "attestdns:bnb:v1" }),
    verifyPayment: createFacilitatorAuthorizationVerifier(bnbPayment.facilitatorUrl), settlement: createBnbSettlement(bnbPayment) });
  const sessions = createWalletSessions(store, origin);
  return createApp({ service, bnbService, sessions, sourcePolicy, ...options, origin, catalog: {
    apiVersion, product: productName, templates: [],
    paymentNetworks: [basePayment?.caip2, bnbPayment?.caip2].filter(network => network !== undefined), verifierNetworks: ["eip155:8453"],
    operations: ["reveal", "equals", "gte"], dynamicUrlsAvailable: true,
  } });
}
