import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { verificationReport, reportMarkdown } from "./report.js";
test("existing paid results produce readable reports without changing or exposing the original proof", () => {
  const original = JSON.parse(readFileSync(new URL("../../docs/evidence/browser-base-x402.json", import.meta.url), "utf8")).receipt;
  const before = JSON.stringify(original); const report = verificationReport(original);
  assert.equal(report.status, "verified"); assert.equal(report.findings[0]!.expected, "READY");
  assert.match(report.summary, /matches "READY"/); assert.equal(report.findings[0]!.outcome, "matched");
  assert.equal(report.findings[0]!.exactValueHidden, false);
  assert.equal(report.findings[0]!.value, null); assert.match(reportMarkdown(report), /## Findings/);
  assert.equal(JSON.stringify(original), before);
});
