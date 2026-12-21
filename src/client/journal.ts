import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, lstat, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { buyerStateSchema, BuyerError, type BuyerState } from "./contracts.js";

export interface BuyerJournal {
  load(): Promise<BuyerState | undefined>;
  save(state: BuyerState): Promise<void>;
  withLock<T>(work: () => Promise<T>): Promise<T>;
}

/** Private local capability/authorization journal. No wallet private key is stored. */
export function createFileBuyerJournal(file: string): BuyerJournal {
  const path = resolve(file); const lock = path + ".lock";
  return {
    async load() {
      try {
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 262144) throw new BuyerError("buyer_journal_invalid");
        const parsed = buyerStateSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
        if (!parsed.success) throw new BuyerError("buyer_journal_invalid");
        return parsed.data;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error instanceof BuyerError ? error : new BuyerError("buyer_journal_invalid");
      }
    },
    async save(state) {
      const parsed = buyerStateSchema.safeParse(state);
      if (!parsed.success) throw new BuyerError("buyer_journal_invalid");
      const temporary = path + "." + randomUUID() + ".tmp";
      try {
        await mkdir(dirname(path), { recursive: true });
        const handle = await open(temporary, "wx", 0o600);
        try { await handle.writeFile(JSON.stringify(parsed.data)); await handle.sync(); } finally { await handle.close(); }
        await rename(temporary, path);
      } catch { throw new BuyerError("buyer_journal_unavailable"); }
      finally { await unlink(temporary).catch(() => undefined); }
    },
    async withLock(work) {
      await mkdir(dirname(path), { recursive: true }).catch(() => { throw new BuyerError("buyer_journal_unavailable"); });
      const token = randomUUID();
      async function claim() {
        const handle = await open(lock, "wx", 0o600);
        try { await handle.writeFile(JSON.stringify({ pid: process.pid, token })); } finally { await handle.close(); }
      }
      try { await claim(); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new BuyerError("buyer_journal_unavailable");
        try {
          const info = await lstat(lock);
          if (!info.isFile() || info.isSymbolicLink() || info.size > 1024) throw new Error();
          const current = JSON.parse(await readFile(lock, "utf8"));
          if (!Number.isSafeInteger(current.pid) || current.pid < 1 || typeof current.token !== "string") throw new Error();
          try { process.kill(current.pid, 0); throw new BuyerError("buyer_journal_locked"); }
          catch (failure) { if ((failure as NodeJS.ErrnoException).code !== "ESRCH") throw new BuyerError("buyer_journal_locked"); }
          // Reclaim only after the recorded process is confirmed absent, never on age alone.
          if ((await readFile(lock, "utf8")) !== JSON.stringify(current)) throw new Error();
          await unlink(lock); await claim();
        } catch { throw new BuyerError("buyer_journal_locked"); }
      }
      try { return await work(); }
      finally {
        try { if (JSON.parse(await readFile(lock, "utf8")).token === token) await unlink(lock); } catch { /* Another process must never lose its lock. */ }
      }
    },
  };
}
