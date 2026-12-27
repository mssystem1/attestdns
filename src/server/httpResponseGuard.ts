import { SourcePolicyError } from "./sourcePolicy.js";
import { dnsResponseMediaType } from "../shared/domainProof.js";

export interface HttpResponseLimits {
  maxHeaderBytes: number;
  maxBodyBytes: number;
  maxWireBytes: number;
  maxJsonDepth: number;
  maxJsonKeys: number;
  maxStreamChunks: number;
}
export const defaultHttpResponseLimits: Readonly<HttpResponseLimits> = Object.freeze({
  maxHeaderBytes: 16_384, maxBodyBytes: 524_288, maxWireBytes: 1_048_576,
  maxJsonDepth: 32, maxJsonKeys: 20_000, maxStreamChunks: 8192,
});
export interface CheckedHttpResponse {
  status: 200;
  contentType: string;
  wireBytes: number;
  bodyBytes: number;
}

/** Accept only an actual SDK response stream. Do not substitute a preliminary HTTPS fetch. */
export function sdkResponseChunk(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data) && data.length <= defaultHttpResponseLimits.maxWireBytes &&
    data.every(item => Number.isInteger(item) && item >= 0 && item <= 255)) return Uint8Array.from(data);
  throw new SourcePolicyError("source_response_invalid", 502);
}

/**
 * Bounds and validates HTTP/1.x bytes emitted by the Primus algorithm's stream callback.
 * The controller must terminate execution on a failure and require finish() before accepting a proof.
 * Only policy metadata leaves this guard; source headers and unrelated JSON fields are never exported.
 */
export class HttpResponseGuard {
  private readonly limits: Readonly<HttpResponseLimits>;
  private pending: Buffer = Buffer.alloc(0);
  private body: Buffer[] = [];
  private wireBytes = 0;
  private bodyBytes = 0;
  private headerBytes = 0;
  private streamChunks = 0;
  private contentType = "";
  private mode?: "length" | "chunked" | "close";
  private remaining = 0;
  private chunkRemaining?: number;
  private chunkCrlf = false;
  private trailers = false;
  private bodyDone = false;
  private failure?: SourcePolicyError;
  private result?: Readonly<CheckedHttpResponse>;

  constructor(limits: Partial<HttpResponseLimits> = {}, private readonly allowDnsJson = false) {
    this.limits = Object.freeze({ ...defaultHttpResponseLimits, ...limits });
    if (Object.values(this.limits).some(value => !Number.isSafeInteger(value) || value < 1 || value > 33_554_432)) {
      throw new Error("Invalid source response limits");
    }
  }

  private reject(code: SourcePolicyError["code"]): never {
    this.failure ??= new SourcePolicyError(code, 502);
    this.pending = Buffer.alloc(0);
    this.body = [];
    throw this.failure;
  }

  push(data: Uint8Array): void {
    if (this.failure) throw this.failure;
    if (this.result) this.reject("source_response_invalid");
    if (!(data instanceof Uint8Array)) this.reject("source_response_invalid");
    if (!data.byteLength) return;
    if (++this.streamChunks > this.limits.maxStreamChunks) this.reject("source_response_too_large");
    if (this.wireBytes + data.byteLength > this.limits.maxWireBytes) this.reject("source_response_too_large");
    this.wireBytes += data.byteLength;
    // Copy SDK memory: the algorithm may reuse its stream buffer after the callback.
    this.pending = Buffer.concat([this.pending, Buffer.from(data)]);
    if (!this.mode) {
      const end = this.pending.indexOf("\r\n\r\n");
      if (end < 0) {
        if (this.pending.length > this.limits.maxHeaderBytes) this.reject("source_response_too_large");
        return;
      }
      this.headerBytes = end + 4;
      if (this.headerBytes > this.limits.maxHeaderBytes) this.reject("source_response_too_large");
      this.readHeaders(this.pending.subarray(0, end).toString("latin1"));
      this.pending = this.pending.subarray(end + 4);
    }
    this.consumeBody();
  }

  private readHeaders(text: string): void {
    const lines = text.split("\r\n");
    const status = /^HTTP\/1\.[01] ([0-9]{3})(?: [\t\x20-\x7e\x80-\xff]*)?$/.exec(lines.shift() ?? "");
    if (!status) this.reject("source_response_invalid");
    const code = Number(status[1]);
    if (code >= 300 && code < 400) this.reject("source_redirect_rejected");
    if (code !== 200) this.reject("source_http_failed");
    if (lines.length > 128) this.reject("source_response_too_large");
    const fields = new Map<string, string>();
    const singular = new Set(["content-length", "transfer-encoding", "content-type", "content-encoding", "location"]);
    for (const line of lines) {
      const colon = line.indexOf(":");
      const name = line.slice(0, colon);
      const value = line.slice(colon + 1);
      if (colon < 1 || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) ||
        /[^\t\x20-\x7e\x80-\xff]/.test(value)) this.reject("source_response_invalid");
      const key = name.toLowerCase();
      if (singular.has(key) && fields.has(key)) this.reject("source_response_invalid");
      fields.set(key, value.trim());
    }
    const encoding = fields.get("content-encoding");
    if (encoding && encoding.toLowerCase() !== "identity") this.reject("source_response_encoding");
    const type = (fields.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!/^application\/(?:json|[a-z0-9!#$&^_.+-]+\+json)$/.test(type) &&
      !(this.allowDnsJson && type === dnsResponseMediaType)) this.reject("source_response_type");
    this.contentType = type;
    const length = fields.get("content-length");
    const transfer = fields.get("transfer-encoding");
    if (length !== undefined && transfer !== undefined) this.reject("source_response_invalid");
    if (transfer !== undefined) {
      if (transfer.toLowerCase() !== "chunked") this.reject("source_response_invalid");
      this.mode = "chunked";
    } else if (length !== undefined) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(length)) this.reject("source_response_invalid");
      this.remaining = Number(length);
      if (!Number.isSafeInteger(this.remaining) || this.remaining > this.limits.maxBodyBytes) this.reject("source_response_too_large");
      this.mode = "length";
    } else this.mode = "close";
  }

  private appendBody(bytes: Buffer): void {
    if (this.bodyBytes + bytes.length > this.limits.maxBodyBytes) this.reject("source_response_too_large");
    this.bodyBytes += bytes.length;
    if (bytes.length) this.body.push(bytes);
  }

  private consumeBody(): void {
    if (this.mode === "length") {
      if (this.pending.length > this.remaining) this.reject("source_response_invalid");
      this.appendBody(this.pending);
      this.remaining -= this.pending.length;
      this.pending = Buffer.alloc(0);
      return;
    }
    if (this.mode === "close") {
      this.appendBody(this.pending);
      this.pending = Buffer.alloc(0);
      return;
    }
    while (this.pending.length) {
      if (this.bodyDone) this.reject("source_response_invalid");
      if (this.trailers) {
        if (this.pending.length < 2) return;
        // This qualified profile accepts no trailer section or subsequent response.
        if (this.pending[0] !== 13 || this.pending[1] !== 10) this.reject("source_response_invalid");
        this.pending = this.pending.subarray(2);
        this.bodyDone = true;
      } else if (this.chunkCrlf) {
        if (this.pending.length < 2) return;
        if (this.pending[0] !== 13 || this.pending[1] !== 10) this.reject("source_response_invalid");
        this.pending = this.pending.subarray(2);
        this.chunkCrlf = false;
        this.chunkRemaining = undefined;
      } else if (this.chunkRemaining === undefined) {
        const end = this.pending.indexOf("\r\n");
        if (end < 0) {
          if (this.pending.length > 1024) this.reject("source_response_invalid");
          return;
        }
        const line = this.pending.subarray(0, end).toString("latin1");
        if (end > 1024 || !/^[0-9a-fA-F]{1,8}(?:;[\x20-\x7e]*)?$/.test(line)) this.reject("source_response_invalid");
        const size = Number.parseInt(line.split(";")[0]!, 16);
        if (this.bodyBytes + size > this.limits.maxBodyBytes) this.reject("source_response_too_large");
        this.pending = this.pending.subarray(end + 2);
        if (size === 0) this.trailers = true;
        else this.chunkRemaining = size;
      } else {
        const size = Math.min(this.pending.length, this.chunkRemaining);
        this.appendBody(this.pending.subarray(0, size));
        this.pending = this.pending.subarray(size);
        this.chunkRemaining -= size;
        if (this.chunkRemaining === 0) this.chunkCrlf = true;
      }
    }
  }

  finish(validateSelected?: (value: unknown) => void): Readonly<CheckedHttpResponse> {
    if (this.failure) throw this.failure;
    if (this.result) return this.result;
    if (!this.mode || this.pending.length || (this.mode === "length" && this.remaining !== 0) ||
      (this.mode === "chunked" && !this.bodyDone)) this.reject("source_response_invalid");
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(this.body, this.bodyBytes)); }
    catch { this.reject("source_json_invalid"); }
    let parsed: unknown;
    try {
      checkJsonComplexity(text!, this.limits);
      parsed = JSON.parse(text!);
    } catch (error) {
      if (error instanceof SourcePolicyError) this.reject(error.code);
      this.reject("source_json_invalid");
    }
    try { validateSelected?.(parsed); } finally { this.body = []; }
    this.result = Object.freeze({ status: 200, contentType: this.contentType, wireBytes: this.wireBytes, bodyBytes: this.bodyBytes });
    return this.result;
  }
}

/** Reject duplicate decoded property names and deep structures before JSON.parse loses that information. */
function checkJsonComplexity(text: string, limits: Readonly<HttpResponseLimits>): void {
  const stack: Array<{ type: string; keys: Set<string> }> = [];
  let keys = 0;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === '"') {
      const start = index;
      let escaped = false;
      while (++index < text.length) {
        const current = text[index];
        if (!escaped && current === '"') break;
        if (!escaped && current === "\\") escaped = true;
        else escaped = false;
      }
      let next = index + 1;
      while (next < text.length && /[\t\r\n ]/.test(text[next]!)) next++;
      if (text[next] === ":") {
        const frame = stack.at(-1);
        const key: string = JSON.parse(text.slice(start, index + 1));
        if (!frame || frame.type !== "{" || frame.keys.has(key)) throw new SourcePolicyError("source_json_invalid", 502);
        if (++keys > limits.maxJsonKeys) throw new SourcePolicyError("source_json_complexity", 502);
        frame.keys.add(key);
      }
    } else if (character === "{" || character === "[") {
      stack.push({ type: character, keys: new Set() });
      if (stack.length > limits.maxJsonDepth) throw new SourcePolicyError("source_json_complexity", 502);
    } else if (character === "}" || character === "]") stack.pop();
  }
}
