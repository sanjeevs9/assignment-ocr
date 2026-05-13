import { describe, it, expect } from "vitest";
import { inspectCitations } from "@/lib/generation/drafter";
import type { DraftRecord } from "@/lib/types";

function mkDraft(content: string, evidence: Record<string, string>): DraftRecord {
  return {
    id: "dft_test",
    draftType: "case_fact_summary",
    instructions: null,
    documentIds: ["doc_x"],
    content,
    evidence,
    patternsApplied: [],
    createdAt: Date.now(),
    editedContent: null,
    editedAt: null,
  };
}

describe("inspectCitations", () => {
  it("resolves every cited tag against the evidence map", () => {
    const d = mkDraft(
      "The court found liability [C1] and awarded damages [C2].",
      { C1: "chunk_a", C2: "chunk_b" },
    );
    const r = inspectCitations(d);
    expect(r.citationCount).toBe(2);
    expect(r.broken.length).toBe(0);
    expect(r.resolved.find((x) => x.tag === "C1")?.chunkId).toBe("chunk_a");
  });

  it("flags broken citations the LLM may have invented", () => {
    const d = mkDraft("Citing [C1] and a fake [C99].", { C1: "chunk_a" });
    const r = inspectCitations(d);
    expect(r.broken).toContain("C99");
    expect(r.resolved.length).toBe(1);
  });

  it("citation density is non-zero when citations exist", () => {
    const d = mkDraft(
      "Sentence one [C1]. Sentence two. Sentence three [C2].",
      { C1: "a", C2: "b" },
    );
    const r = inspectCitations(d);
    expect(r.citationDensity).toBeGreaterThan(0);
  });
});
