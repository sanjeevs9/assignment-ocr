import { describe, it, expect } from "vitest";
import { computeDiff } from "@/lib/learning/diff";

describe("computeDiff", () => {
  it("returns similarity 1.0 for identical text", () => {
    const d = computeDiff("hello world", "hello world");
    expect(d.similarity).toBe(1);
    expect(d.addedSentences).toEqual([]);
    expect(d.removedSentences).toEqual([]);
  });

  it("captures added and removed sentences", () => {
    const before = "The plaintiff is Hardman. The court is in NY.";
    const after = "Our client is Hardman. The court is in NY. The relief is damages.";
    const d = computeDiff(before, after);
    expect(d.addedSentences.length).toBeGreaterThan(0);
    expect(d.similarity).toBeGreaterThan(0);
    expect(d.similarity).toBeLessThan(1);
  });

  it("similarity falls when one text is empty", () => {
    const d = computeDiff("hello world this is content", "");
    expect(d.similarity).toBeLessThan(0.1);
  });
});
