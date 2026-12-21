import { waitUntil } from "@vercel/functions";
import { randomUUID } from "node:crypto";
import { createRuntime } from "../dist/server/runtime.js";
let runtime;
export default async function handler(request, response) {
  try {
    runtime ??= createRuntime(undefined, { background: work => waitUntil(work) }).catch(error => { runtime = undefined; throw error; });
    const app = await runtime;
    const url = new URL(request.url, "https://ai-pulse.tech");
    const route = url.searchParams.get("__attestdnsRoute") ?? request.query?.__attestdnsRoute;
    url.searchParams.delete("__attestdnsRoute");
    url.pathname = typeof route === "string" ? "/" + route.replace(/^\/+/, "") : url.pathname.replace(/^\/attestdns\/api(?=\/|$)/, "") || "/";
    request.url = url.pathname + url.search;
    return app(request, response);
  } catch {
    if (!response.headersSent) { const requestId = randomUUID(); response.setHeader("X-Request-ID", requestId);
      response.setHeader("Cache-Control", "no-store");
      response.status(503).json({ error: { code: "service_startup_unavailable", message: "AttestDNS is temporarily unavailable. Retry the same job.", requestId, retryable: true, paymentState: "unknown" } }); }
  }
}
