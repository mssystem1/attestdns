import { verifyRequestSchema } from "../shared/contracts.js";
import { sourceDnsEndpoint } from "./dohResolver.js";
import { SourcePolicy, SourcePolicyError } from "./sourcePolicy.js";

const policy = new SourcePolicy();
const fixtures = [
  { hostname: "cloudflare.com", expected: "accepted" },
  { hostname: "malware.testcategory.com", expected: "source_domain_blocked" },
  { hostname: "dnssec-failed.org", expected: "source_dns_failed" },
] as const;
const checks = await Promise.all(fixtures.map(async fixture => {
  try {
    const source = await policy.prepare(verifyRequestSchema.parse({
      targetUrl: "https://" + fixture.hostname, parsePath: "$.status", recipient: "0x" + "1".repeat(40),
    }));
    return { ...fixture, actual: "accepted", passed: fixture.expected === "accepted" && source.dnssec === "secure",
      dnssec: source.dnssec, addressFamilies: [...new Set(source.addresses.map(item => item.family))] };
  } catch (error) {
    const actual = error instanceof SourcePolicyError ? error.code : "source_check_failed";
    return { ...fixture, actual, passed: actual === fixture.expected };
  }
}));
console.info(JSON.stringify({ check: "source_preflight_only", provider: sourceDnsEndpoint, checks,
  primusAttestations: 0, buyerPaymentsSubmitted: 0, remoteDestinationPinningTested: false }));
if (checks.some(check => !check.passed)) process.exitCode = 1;
