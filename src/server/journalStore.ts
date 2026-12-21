import { createHash, randomBytes } from "node:crypto";

export class JournalError extends Error {
  constructor() { super("The durable job store is unavailable. Retry the same request."); this.name = "JournalError"; }
}
export const capability = () => randomBytes(32).toString("base64url");
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export interface Versioned { revision: number }
export interface JournalStore {
  get<T>(key: string): Promise<T | null>;
  create(key: string, value: unknown, ttlSeconds: number): Promise<boolean>;
  consume<T>(key: string): Promise<T | null>;
  put(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  claim<T extends Versioned>(key: string, value: T, uniqueKey: string, ttlSeconds: number): Promise<string | null>;
  replace<T extends Versioned>(key: string, revision: number, value: T, ttlSeconds: number): Promise<boolean>;
  index(owner: string, id: string, createdAt: number): Promise<void>;
  history(owner: string, before: string, limit: number): Promise<string[]>;
  stats(): Promise<{ attestations: number; wallets: number; sources: number }>;
}

const claimScript = `local found=redis.call('GET',KEYS[2]); if found then return found end
if redis.call('EXISTS',KEYS[1])==1 then return '__conflict__' end
redis.call('SET',KEYS[1],ARGV[1],'EX',ARGV[3]); redis.call('SET',KEYS[2],ARGV[2],'EX',ARGV[3]); return false`;
const replaceScript = `local old=redis.call('GET',KEYS[1]); if not old then return 0 end
local decoded=cjson.decode(old); if decoded.revision~=tonumber(ARGV[1]) then return 0 end
local updated=cjson.decode(ARGV[2]); redis.call('SET',KEYS[1],ARGV[2],'EX',ARGV[3]);
if updated.stage=='completed' and decoded.stage~='completed' then
redis.call('SADD',KEYS[2],updated.id); redis.call('SADD',KEYS[3],updated.owner); redis.call('SADD',KEYS[4],updated.sourceHost); end; return 1`;

/** Uses PULSE's existing KV REST service and command conventions, with product-only keys and atomic claims. */
export function createRedisJournal(url: string, token: string, options: { fetch?: typeof fetch; namespace?: string } = {}): JournalStore {
  const endpoint = new URL(url);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
    endpoint.pathname !== "/" || !token) throw new JournalError();
  const namespace = options.namespace ?? "attestdns:v1";
  if (!/^[a-zA-Z0-9:_-]{1,100}$/.test(namespace)) throw new JournalError();
  const key = (value: string) => namespace + ":" + value;
  const fetcher = options.fetch ?? fetch;
  async function command<T>(args: unknown[]): Promise<T> {
    try {
      const response = await fetcher(endpoint, { method: "POST", redirect: "error", credentials: "omit",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(args), signal: AbortSignal.timeout(8000) });
      if (!response.ok || !response.body) { await response.body?.cancel(); throw new JournalError(); }
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
      try {
        while (true) { const item = await reader.read(); if (item.done) break;
          size += item.value.byteLength; if (size > 1_048_576 || chunks.length >= 2048) throw new JournalError(); chunks.push(item.value); }
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      const decoded = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
      if (!decoded || decoded.error || !Object.hasOwn(decoded, "result")) throw new JournalError();
      return decoded.result as T;
    } catch { throw new JournalError(); }
  }
  const decode = <T>(value: string | null): T | null => { if (value === null) return null; try { return JSON.parse(value) as T; } catch { throw new JournalError(); } };
  const ttl = (seconds: number) => { if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 31_536_000) throw new JournalError(); return seconds; };
  return {
    get: async <T>(name: string) => decode<T>(await command(["GET", key(name)])),
    create: async (name, value, seconds) => await command(["SET", key(name), JSON.stringify(value), "EX", ttl(seconds), "NX"]) === "OK",
    consume: async <T>(name: string) => decode<T>(await command(["GETDEL", key(name)])),
    put: async (name, value, seconds) => { if (await command(["SET", key(name), JSON.stringify(value), "EX", ttl(seconds)]) !== "OK") throw new JournalError(); },
    claim: async (name, value, unique, seconds) => {
      const result = await command<string | null>(["EVAL", claimScript, 2, key(name), key(unique), JSON.stringify(value), name, ttl(seconds)]);
      return result;
    },
    replace: async (name, revision, value, seconds) => await command(["EVAL", replaceScript, 4, key(name), key("stats:completed"), key("stats:wallets"), key("stats:sources"), revision, JSON.stringify(value), ttl(seconds)]) === 1,
    index: async (owner, id, createdAt) => { await command(["ZADD", key("history:" + owner.toLowerCase()), 0, createdAt.toString().padStart(16, "0") + ":" + id]); },
    history: async (owner, before, limit) => command(["ZREVRANGEBYLEX", key("history:" + owner.toLowerCase()), before === "+" ? "+" : "(" + before, "-", "LIMIT", 0, Math.min(51, limit)]),
    stats: async () => {
      const attestations = await command<number>(["SCARD", key("stats:completed")]);
      const wallets = await command<number>(["SCARD", key("stats:wallets")]);
      const sources = await command<number>(["SCARD", key("stats:sources")]);
      return { attestations, wallets, sources };
    },
  };
}

/** Explicit local test adapter. Production never falls back to memory. */
export function createMemoryJournal(now = Date.now): JournalStore {
  const records = new Map<string, { value: unknown; until: number }>();
  const indexes = new Map<string, Map<string, number>>();
  const completed = new Set<string>(); const wallets = new Set<string>(); const sources = new Set<string>();
  const read = <T>(key: string): T | null => { const item = records.get(key); if (!item || item.until <= now()) { records.delete(key); return null; } return structuredClone(item.value) as T; };
  const write = (key: string, value: unknown, seconds: number) => records.set(key, { value: structuredClone(value), until: now() + seconds * 1000 });
  return {
    get: async <T>(key: string) => read<T>(key),
    create: async (key, value, seconds) => { if (read(key)) return false; write(key, value, seconds); return true; },
    consume: async <T>(key: string) => { const value = read<T>(key); records.delete(key); return value; },
    put: async (key, value, seconds) => { write(key, value, seconds); },
    claim: async (key, value, unique, seconds) => { const found = read<string>(unique); if (found) return found; if (read(key)) return "__conflict__"; write(key, value, seconds); write(unique, key, seconds); return null; },
    replace: async (key, revision, value, seconds) => {
      const old = read<Versioned>(key); if (!old || old.revision !== revision) return false;
      write(key, value, seconds);
      const item = value as Versioned & { id?: string; owner?: string; sourceHost?: string; stage?: string };
      if (item.stage === "completed") { completed.add(item.id!); wallets.add(item.owner!); sources.add(item.sourceHost!); }
      return true;
    },
    index: async (owner, id, score) => { const entries = indexes.get(owner) ?? new Map(); entries.set(id, score); indexes.set(owner, entries); },
    history: async (owner, before, limit) => [...(indexes.get(owner) ?? [])].map(([id, score]) => score.toString().padStart(16, "0") + ":" + id).filter(value => before === "+" || value < before).sort().reverse().slice(0, limit),
    stats: async () => ({ attestations: completed.size, wallets: wallets.size, sources: sources.size }),
  };
}
