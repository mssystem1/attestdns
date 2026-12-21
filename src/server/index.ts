import { createRuntime } from "./runtime.js";
import { readConfiguration } from "./config.js";

const configuration = readConfiguration();
const { port } = configuration;
const server = (await createRuntime(configuration)).listen(port, configuration.host, () => {
  console.info(`AttestDNS API listening on port ${port}`);
});
for (const event of ["SIGINT", "SIGTERM"] as const) {
  process.once(event, () => server.close());
}
