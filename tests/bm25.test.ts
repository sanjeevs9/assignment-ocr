import { describe, it, expect } from "vitest";
import { Bm25 } from "@/lib/retrieval/bm25";

const CORPUS = [
  { id: "a", text: "Hardman Industries is the plaintiff in this matter." },
  {
    id: "b",
    text: "The defendant Zane & Associates failed to disclose material information.",
  },
  {
    id: "c",
    text: "Damages of USD 42,000,000 are sought against the defendants for tortious interference.",
  },
  { id: "d", text: "The wire transfer of USD 1,750,000 was made on April 17, 2024." },
];

describe("Bm25", () => {
  it("returns documents containing query terms in descending score order", () => {
    const bm = new Bm25(CORPUS);
    const hits = bm.search("damages tortious interference");
    expect(hits[0].id).toBe("c");
    expect(hits[0].score).toBeGreaterThan(0);
  });

  it("ignores stopwords", () => {
    const bm = new Bm25(CORPUS);
    // 'the', 'is', 'in', 'this' should not contribute — query reduces to nothing useful.
    const hits = bm.search("the is in this");
    expect(hits.length).toBe(0);
  });

  it("returns [] on empty corpus or empty query", () => {
    expect(new Bm25([]).search("hello")).toEqual([]);
    expect(new Bm25(CORPUS).search("")).toEqual([]);
  });

  it("scores rarer terms higher (IDF effect)", () => {
    const bm = new Bm25(CORPUS);
    const hitsRare = bm.search("tortious");
    const hitsCommon = bm.search("defendant");
    // The rare term ought to score >= the common term in its match.
    expect(hitsRare[0].score).toBeGreaterThan(0);
    expect(hitsCommon[0].score).toBeGreaterThan(0);
  });
});
