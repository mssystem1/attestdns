import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { existsSync } from "node:fs";
export default defineConfig({
  base: "/attestdns/", envDir: existsSync("../../apps/web/package.json") ? "../.." : ".",
  define: { "import.meta.env.VITE_USE_PROXY": JSON.stringify("1"), "import.meta.env.VITE_ENABLED_NETWORKS": JSON.stringify("base") },
  plugins: [nodePolyfills({ include: ["crypto", "buffer", "stream", "util"], globals: { Buffer: true, global: true, process: true } })],
  resolve: { dedupe: ["react", "react-dom"] },
  server: { host: "127.0.0.1", port: 5182, proxy: {
    "/attestdns/api": { target: "http://127.0.0.1:4200", rewrite: value => value.replace(/^\/attestdns\/api/, "") },
    "/v1": { target: "http://127.0.0.1:4000" }, "/base/v1": { target: "http://127.0.0.1:4000" },
  } },
  build: { outDir: "web-dist", sourcemap: false },
});
