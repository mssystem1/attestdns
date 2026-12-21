import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpResponseGuard, sdkResponseChunk } from "./httpResponseGuard.js";
import { SourcePolicyError } from "./sourcePolicy.js";

const response = (body = '{"status":"COMPLETED"}', headers: string[] = [], status = "200 OK") => Buffer.from(
  `HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n${headers.length ? headers.join("\r\n") + "\r\n" : ""}\r\n${body}`,
);
const isCode = (code: string) => (error: unknown) => error instanceof SourcePolicyError && error.code === code;
const run = (bytes: Uint8Array) => { const guard = new HttpResponseGuard(); guard.push(bytes); return guard.finish(); };

test("actual HTTP status, headers and multibyte JSON are handled across every possible stream split", () => {
  const bytes = response('{"status":"COMPLETED","name":"Тест"}');
  for (let split = 0; split <= bytes.length; split++) {
    const guard = new HttpResponseGuard();
    guard.push(bytes.subarray(0, split));
    guard.push(bytes.subarray(split));
    assert.deepEqual(guard.finish(), { status: 200, contentType: "application/json", wireBytes: bytes.length,
      bodyBytes: Buffer.byteLength('{"status":"COMPLETED","name":"Тест"}') });
    assert.deepEqual(Object.keys(guard.finish()).sort(), ["bodyBytes", "contentType", "status", "wireBytes"]);
  }
});

test("redirects and upstream errors reject before receiving any body and retain a sticky failure", () => {
  for (const [status, code] of [["302 Found", "source_redirect_rejected"], ["401 Unauthorized", "source_http_failed"], ["503 Unavailable", "source_http_failed"]]) {
    const guard = new HttpResponseGuard();
    assert.throws(() => guard.push(response("", ["Location: http://169.254.169.254/private-cookie"], status)), isCode(code!));
    assert.throws(() => guard.finish(), isCode(code!));
    assert.throws(() => guard.push(response()), isCode(code!));
  }
});

test("encoded and non-JSON responses fail with diagnostics excluding their header values", () => {
  assert.throws(() => run(response("{}", ["Content-Encoding: gzip"])), isCode("source_response_encoding"));
  assert.throws(() => run(Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\nprivate-cookie")), error => {
    assert.ok(isCode("source_response_type")(error));
    assert.equal((error as Error).message.includes("private-cookie"), false);
    return true;
  });
  assert.equal(run(response("{}", ["Content-Encoding: identity"])).bodyBytes, 2);
});

test("declared, streamed, header and total-wire sizes have enforced limits", () => {
  const declared = new HttpResponseGuard({ maxBodyBytes: 2 });
  assert.throws(() => declared.push(response('{"value":123}')), isCode("source_response_too_large"));
  const streamed = new HttpResponseGuard({ maxBodyBytes: 2 });
  streamed.push(Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{}"));
  assert.throws(() => streamed.push(Buffer.from(" ")), isCode("source_response_too_large"));
  const header = new HttpResponseGuard({ maxHeaderBytes: 16 });
  assert.throws(() => header.push(Buffer.from("HTTP/1.1 200 OK\r\nX-Long: private-header")), isCode("source_response_too_large"));
  const wire = new HttpResponseGuard({ maxWireBytes: 8 });
  assert.throws(() => wire.push(response()), isCode("source_response_too_large"));
  const chunks = new HttpResponseGuard({ maxStreamChunks: 2 });
  chunks.push(Buffer.from("H"));
  chunks.push(Buffer.from("T"));
  assert.throws(() => chunks.push(Buffer.from("T")), isCode("source_response_too_large"));
});

test("ambiguous framing, duplicate critical headers, folding and extra responses are rejected", () => {
  for (const bytes of [
    response("{}", ["Content-Length: 2"]), response("{}", ["Transfer-Encoding: chunked"]),
    response("{}", ["Content-Type: application/json"]), response("{}", [" folded: value"]),
    Buffer.concat([response(), response()]),
    Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2, 2\r\n\r\n{}"),
  ]) assert.throws(() => run(bytes), isCode("source_response_invalid"));
  assert.throws(() => run(response().subarray(0, -1)), isCode("source_response_invalid"));
});

test("chunked JSON is decoded with bounded size across single-byte input chunks", () => {
  const bytes = Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: application/problem+json; charset=utf-8\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{\"x\"\r\n3\r\n:1}\r\n0\r\n\r\n");
  const guard = new HttpResponseGuard();
  for (const byte of bytes) guard.push(Uint8Array.of(byte));
  assert.deepEqual(guard.finish(), { status: 200, contentType: "application/problem+json", wireBytes: bytes.length, bodyBytes: 7 });
  assert.throws(() => run(bytes.subarray(0, -1)), isCode("source_response_invalid"));
  assert.throws(() => run(Buffer.concat([bytes, Buffer.from("extra")])), isCode("source_response_invalid"));
  const oversized = new HttpResponseGuard({ maxBodyBytes: 2 });
  assert.throws(() => oversized.push(bytes), isCode("source_response_too_large"));
});

test("invalid chunk delimiters, trailers and premature completion cannot pass", () => {
  const prefix = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n";
  for (const body of ["2\r\n{}xx0\r\n\r\n", "2\r\n{}\r\n0\r\nSet-Cookie: private\r\n\r\n", "zz\r\n{}", "2\r\n{"]) {
    assert.throws(() => run(Buffer.from(prefix + body)), isCode("source_response_invalid"));
  }
});

test("JSON depth, total keys, duplicate decoded keys, invalid UTF-8 and invalid JSON fail", () => {
  const deep = new HttpResponseGuard({ maxJsonDepth: 2 });
  deep.push(response('{"x":{"y":{"z":1}}}'));
  assert.throws(() => deep.finish(), isCode("source_json_complexity"));
  const keys = new HttpResponseGuard({ maxJsonKeys: 1 });
  keys.push(response('{"x":1,"y":2}'));
  assert.throws(() => keys.finish(), isCode("source_json_complexity"));
  for (const text of ['{"x":1,"x":2}', '{"x":1,"\\u0078":2}', '{"x":1,}', '{"x":"unterminated}', "[] []"]) {
    assert.throws(() => run(response(text)), isCode("source_json_invalid"));
  }
  const invalidUtf8 = response('{"x":"a"}');
  invalidUtf8[invalidUtf8.length - 3] = 0xff;
  assert.throws(() => run(invalidUtf8), isCode("source_json_invalid"));
  assert.equal(run(response('{"x":{"name":1},"y":{"name":2},"text":"{\\\"deep\\\":[]}"}')).status, 200);
});

test("SDK stream values require actual bytes and buffer reuse cannot alter accepted JSON", () => {
  assert.deepEqual([...sdkResponseChunk(new Uint8Array([1, 2]).buffer)], [1, 2]);
  assert.deepEqual([...sdkResponseChunk([1, 2])], [1, 2]);
  for (const value of ["response-string", { data: "private" }, [256], [-1], [1.2]]) assert.throws(() => sdkResponseChunk(value), isCode("source_response_invalid"));
  const bytes = response();
  const guard = new HttpResponseGuard();
  guard.push(bytes);
  bytes.fill(0);
  assert.equal(guard.finish().status, 200);
  assert.throws(() => guard.push(Uint8Array.of(1)), isCode("source_response_invalid"));
});

test("missing streams and invalid configured limits fail closed", () => {
  assert.throws(() => new HttpResponseGuard().finish(), isCode("source_response_invalid"));
  assert.throws(() => new HttpResponseGuard({ maxBodyBytes: 0 }), /Invalid source response limits/);
  assert.throws(() => new HttpResponseGuard({ maxJsonDepth: Infinity }), /Invalid source response limits/);
});
