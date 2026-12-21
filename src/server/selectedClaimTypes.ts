import type { Claim } from "../shared/contracts.js";
import { ProofExecutionError } from "./publicProofProtocol.js";

/** Type/presence checks only. Primus performs every comparison and signs the original result. */
export function validateSelectedClaimTypes(body: unknown, claims: ReadonlyArray<Readonly<Claim>>): void {
  for (const claim of claims) {
    let selected = body;
    for (const token of claim.path.matchAll(/\.([A-Za-z_][A-Za-z0-9_-]*)|\[(0|[1-9][0-9]{0,5})\]/g)) {
      const property = token[1];
      const key = property ?? token[2]!;
      if (!selected || typeof selected !== "object" || (property !== undefined ? Array.isArray(selected) : !Array.isArray(selected)) ||
        !Object.hasOwn(selected, key)) throw new ProofExecutionError("proof_field_missing");
      selected = (selected as Record<string, unknown>)[key];
    }
    if (claim.operation === "reveal") {
      if ((selected !== null && typeof selected === "object") || (typeof selected === "number" && !Number.isFinite(selected))) {
        throw new ProofExecutionError("proof_source_parse_failed");
      }
    } else if (claim.operation === "equals") {
      if (typeof selected !== "string") throw new ProofExecutionError("proof_source_parse_failed");
    } else if (!((typeof selected === "number" && Number.isFinite(selected)) ||
      (typeof selected === "string" && selected.length <= 512 && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(selected)))) {
      throw new ProofExecutionError("proof_source_parse_failed");
    }
  }
}
