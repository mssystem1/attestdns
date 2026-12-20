import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 4200);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port");
const server = createApp().listen(port, process.env.HOST ?? "127.0.0.1", () => {
  console.info(`AttestDNS API listening on port ${port}`);
});
for (const event of ["SIGINT", "SIGTERM"] as const) {
  process.once(event, () => server.close());
}
