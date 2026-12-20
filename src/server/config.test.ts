import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfiguration, readPrimusCredentials } from "./config.js";

const credentials = {
  PRIMUS_APP_ID_ATTESTDNS: "attestdns-test",
  PRIMUS_APP_SECRET_ATTESTDNS: "0x" + "1".repeat(64),
};
test("AttestDNS credentials and port use product-scoped environment keys", () => {
  assert.equal(readPrimusCredentials(credentials)?.appId, "attestdns-test");
  assert.equal(readConfiguration({ ...credentials, ATTESTDNS_PORT: "4321" }).port, 4321);
  assert.equal(readPrimusCredentials({}), undefined);
});
test("partial or malformed credentials fail with key names and no values", () => {
  for (const input of [
    { PRIMUS_APP_ID_ATTESTDNS: "sensitive-project" },
    { ...credentials, PRIMUS_APP_SECRET_ATTESTDNS: "sensitive-key" },
    { ...credentials, PRIMUS_APP_ID_ATTESTDNS: "sensitive-project/invalid" },
  ]) {
    assert.throws(() => readPrimusCredentials(input), error => {
      assert.equal((error as Error).message.includes("sensitive"), false);
      return /PRIMUS_APP_(ID|SECRET)_ATTESTDNS/.test((error as Error).message);
    });
  }
});
test("invalid server ports fail during startup", () => {
  for (const port of ["0", "-1", "NaN", "65536", "4200.5"]) {
    assert.throws(() => readConfiguration({ ATTESTDNS_PORT: port }), /ATTESTDNS_PORT/);
  }
});
