import { copyFile, lstat, mkdir, readdir, readFile, realpath } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../", import.meta.url));
const pulseCdpSource = fileURLToPath(new URL("../../../packages/payments/src/cdpAuth.ts", import.meta.url));
if (existsSync(pulseCdpSource)) {
  const prefix = "// Reused unchanged from PULSE: packages/payments/src/cdpAuth.ts.\n";
  const canonical = (await readFile(pulseCdpSource, "utf8")).replace(/\r\n/g, "\n");
  const reused = (await readFile(path.join(source, "src/server/pulseCdpAuth.ts"), "utf8")).replace(/\r\n/g, "\n");
  if (reused !== prefix + canonical) throw new Error("Refresh the unchanged PULSE CDP authentication helper before exporting");
}
const destinationArg = process.argv.indexOf("--destination");
if (destinationArg < 0 || !process.argv[destinationArg + 1]) {
  throw new Error("Provide --destination pointing to the separate AttestDNS Git checkout");
}
const destination = await realpath(path.resolve(process.argv[destinationArg + 1]));
if (destination === path.resolve(source) || destination.startsWith(path.resolve(source) + path.sep)) {
  throw new Error("The export destination must be a separate checkout");
}
if (!(await lstat(path.join(destination, ".git"))).isDirectory()) {
  throw new Error("The export destination must contain its own .git directory");
}
const roots = ["README.md", "package.json", "package-lock.json", ".gitignore", ".env.example", "index.html", "vite.config.ts", "vercel.json", "api", "tsconfig.server.json", "tsconfig.web.json", "src", "docs", "scripts", ".github", "public", "fixtures/public-source.json", "fixtures/buyer-request.json"];
const allowedExtensions = new Set([".md", ".json", ".ts", ".tsx", ".mts", ".mjs", ".css", ".html", ".yml", ".yaml"]);

async function copy(relative) {
  const from = path.join(source, relative);
  const stat = await lstat(from);
  if (stat.isSymbolicLink()) throw new Error(`Export cannot include a symlink: ${relative}`);
  if (stat.isDirectory()) {
    for (const name of await readdir(from)) await copy(path.join(relative, name));
    return;
  }
  const name = path.basename(relative);
  if (name.startsWith(".env") && name !== ".env.example") throw new Error("Environment credentials cannot be exported");
  if (!allowedExtensions.has(path.extname(name)) && ![".gitignore", ".env.example"].includes(name)) {
    throw new Error(`Unexpected product artifact: ${relative}`);
  }
  const to = path.join(destination, relative);
  await mkdir(path.dirname(to), { recursive: true });
  await copyFile(from, to);
  console.info(relative);
}

for (const root of roots) await copy(root);
