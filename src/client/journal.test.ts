import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, stat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { createFileBuyerJournal } from "./journal.js";
import { BuyerError, usdcAtomic, type BuyerState } from "./contracts.js";
import { verifyRequestSchema } from "../shared/contracts.js";

async function directory(context: TestContext) {
  const parent = await realpath(tmpdir()); const folder = await mkdtemp(join(parent, "attestdns-buyer-"));
  context.after(async () => { if (!resolve(folder).startsWith(parent + sep + "attestdns-buyer-")) throw new Error("Unexpected test cleanup path"); await rm(folder, { recursive: true, force: true }); });
  return folder;
}
const prepared = (): BuyerState => ({ version: 1, phase: "prepared", apiBase: "https://www.ai-pulse.tech/attestdns/api", buyer: "0x" + "1".repeat(40),
  expectedPayTo: "0x" + "2".repeat(40), maxAmount: "50000", createdAt: Date.now(), idempotencyKey: randomBytes(32).toString("base64url"),
  recoveryToken: randomBytes(32).toString("base64url"), request: verifyRequestSchema.parse({ targetUrl: "https://example.com/data", parsePath: "$.status", recipient: "0x" + "1".repeat(40) }) });

test("buyer journal persists private recovery data atomically without wallet key material", async context => {
  const path = join(await directory(context), "buyer.json"); const journal = createFileBuyerJournal(path); const state = prepared();
  await journal.withLock(async () => { assert.equal(await journal.load(), undefined); await journal.save(state); });
  assert.deepEqual(await createFileBuyerJournal(path).load(), state);
  assert.equal((await readFile(path, "utf8")).includes("privateKey"), false);
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("buyer journal rejects simultaneous ownership and reclaims only a confirmed exited process", async context => {
  const path = join(await directory(context), "buyer.json"); const first = createFileBuyerJournal(path); const second = createFileBuyerJournal(path);
  let release!: () => void; let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
  const holding = first.withLock(async () => { started(); await new Promise<void>(resolve => { release = resolve; }); });
  await ready;
  await assert.rejects(second.withLock(async () => {}), error => error instanceof BuyerError && error.code === "buyer_journal_locked");
  release(); await holding;
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { windowsHide: true, stdio: "ignore" }); await once(child, "exit");
  assert.equal(child.exitCode, 0); await writeFile(path + ".lock", JSON.stringify({ pid: child.pid, token: "exited-child" }));
  await second.withLock(async () => { await second.save(prepared()); });
});

test("buyer journal does not overwrite an unrelated or corrupted state file", async context => {
  const path = join(await directory(context), "buyer.json"); const original = '{"unrelated":"keep"}'; await writeFile(path, original);
  await assert.rejects(createFileBuyerJournal(path).load(), error => error instanceof BuyerError && error.code === "buyer_journal_invalid");
  assert.equal(await readFile(path, "utf8"), original);
});

test("USDC spend caps convert exactly and reject excess precision rather than rounding", () => {
  assert.equal(usdcAtomic("0.01"), "10000"); assert.equal(usdcAtomic("1.123456"), "1123456");
  for (const value of ["0", "-1", "1e-2", "0.0000001", "1.1234567", " 0.01"]) assert.throws(() => usdcAtomic(value));
});
