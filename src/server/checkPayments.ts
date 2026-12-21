import { loadProductEnvironment } from "./config.js";
import { readBasePaymentConfiguration, readBaseProviderConfiguration } from "./paymentConfig.js";
import { probeBasePaymentProvider } from "./paymentReadiness.js";

try {
  const environment = loadProductEnvironment();
  const payment = readBasePaymentConfiguration(environment);
  const result = await probeBasePaymentProvider(readBaseProviderConfiguration(environment));
  console.info(JSON.stringify({ productPaymentConfigured: Boolean(payment), ...result,
    check: "read_only_provider_probe", buyerPaymentsSubmitted: 0,
    activation: "Requires qualified source execution, durable recovery and a funded zero-ETH acceptance test." }));
  if (!result.checksPass) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error && /^(?:Review |(?:BASE|ARBITRUM|X_LAYER)_RPC)/.test(error.message) ? error.message : "Payment provider configuration is invalid.");
  process.exitCode = 1;
}
