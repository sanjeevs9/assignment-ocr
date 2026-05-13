import { describe, it, expect, beforeAll } from "vitest";
import { commitPatterns, listPatterns } from "@/lib/learning/patterns";
import { renderActivePatterns } from "@/lib/learning/memory";
import { getDb, resetDb } from "@/lib/db";

beforeAll(() => {
  // Touch the DB so the schema is initialised before we start poking patterns.
  getDb();
});

describe("pattern store", () => {
  it("inserts new patterns when no near-duplicate exists", () => {
    const recs = commitPatterns(
      [
        {
          category: "phrasing",
          rule: "Use 'our client' instead of 'Plaintiff' in case summaries.",
          examples: ["replaced Plaintiff with our client"],
        },
        {
          category: "structure",
          rule: "Insert a 'Key Risks' section after Background Facts.",
          examples: ["added Key Risks block"],
        },
      ],
      "case_fact_summary",
    );
    expect(recs.length).toBe(2);
    expect(recs.every((r) => r.observations === 1)).toBe(true);
  });

  it("reinforces a near-duplicate rule instead of inserting", () => {
    const before = listPatterns("case_fact_summary").length;
    const recs = commitPatterns(
      [
        {
          // Same intent, slightly different wording — Dice ≥ 0.78 should match.
          category: "phrasing",
          rule: "Prefer 'our client' over 'Plaintiff' in case fact summaries.",
          examples: ["another instance"],
        },
      ],
      "case_fact_summary",
    );
    const after = listPatterns("case_fact_summary").length;
    expect(after).toBe(before); // no new row
    expect(recs[0].observations).toBeGreaterThanOrEqual(2);
  });

  it("scopes patterns: a different draft type doesn't reinforce", () => {
    const recs = commitPatterns(
      [
        {
          category: "phrasing",
          rule: "Use 'our client' instead of 'Plaintiff' in case summaries.",
          examples: ["wrong-scope test"],
        },
      ],
      "title_review",
    );
    expect(recs[0].observations).toBe(1); // fresh insert under new scope
  });

  it("renderActivePatterns returns active rules grouped by category", () => {
    const { rendered, applied } = renderActivePatterns("case_fact_summary");
    expect(applied.length).toBeGreaterThan(0);
    expect(rendered).toMatch(/PHRASING/);
    expect(rendered).toMatch(/STRUCTURE/);
    // Phrasing rule should mention the observation count we accumulated above.
    expect(rendered).toMatch(/×2/);
  });
});

describe("resetDb cleanup", () => {
  it("closes cleanly", () => {
    expect(() => resetDb()).not.toThrow();
  });
});
