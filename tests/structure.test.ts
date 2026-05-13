import { describe, it, expect } from "vitest";
import { regexCandidates } from "@/lib/ingestion/structure";

describe("regexCandidates", () => {
  const SAMPLE = `
    Hardman Industries v. Zane & Associates, P.C.
    Index No. 651234/2025
    Plot No. 482/B
    Filed on May 2, 2025. Acquired August 9, 2011.
    Damages of USD 4,250,000.00 sought, with an additional Rs. 12,500 in costs.
  `;

  it("picks up monetary amounts in multiple currencies", () => {
    const c = regexCandidates(SAMPLE);
    expect(c.monetary_amounts.some((m) => m.includes("4,250,000"))).toBe(true);
    expect(c.monetary_amounts.some((m) => m.includes("12,500"))).toBe(true);
  });

  it("extracts dates in mixed formats", () => {
    const c = regexCandidates(SAMPLE);
    expect(c.dates.length).toBeGreaterThanOrEqual(2);
  });

  it("extracts case numbers", () => {
    const c = regexCandidates(SAMPLE);
    expect(c.case_numbers.some((s) => s.includes("651234"))).toBe(true);
  });

  it("extracts property references", () => {
    const c = regexCandidates(SAMPLE);
    expect(c.property_references.some((s) => s.includes("482"))).toBe(true);
  });

  it("extracts parties from 'X v. Y' pattern", () => {
    const c = regexCandidates(SAMPLE);
    expect(c.parties.length).toBeGreaterThanOrEqual(2);
  });
});
