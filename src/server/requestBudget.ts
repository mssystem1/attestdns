import { SourcePolicyError } from "./sourcePolicy.js";

/** Bound unauthenticated quote preparation by socket identity, without trusting a body wallet or forwarded headers. */
export class RequestBudget {
  private readonly entries = new Map<string, { start: number; used: number }>();
  private nextCleanup = 0;
  constructor(private readonly options = {
    requestsPerWindow: 60, windowMs: 60_000, maxIdentities: 10_000, now: Date.now,
  }) {
    for (const value of [options.requestsPerWindow, options.windowMs, options.maxIdentities]) {
      if (!Number.isSafeInteger(value) || value < 1) throw new Error("Invalid request budget");
    }
  }
  take(identity: string): void {
    const now = this.options.now();
    if (now >= this.nextCleanup) {
      for (const [key, entry] of this.entries) if (now - entry.start >= this.options.windowMs) this.entries.delete(key);
      this.nextCleanup = now + Math.min(1000, this.options.windowMs);
    }
    let entry = this.entries.get(identity);
    if (!entry || now < entry.start || now - entry.start >= this.options.windowMs) {
      if (!entry && this.entries.size >= this.options.maxIdentities) throw new SourcePolicyError("source_busy", 429);
      entry = { start: now, used: 0 };
      this.entries.set(identity, entry);
    }
    if (entry.used >= this.options.requestsPerWindow) throw new SourcePolicyError("source_busy", 429);
    entry.used++;
  }
}
