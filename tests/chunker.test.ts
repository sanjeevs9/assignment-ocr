import { describe, it, expect } from "vitest";
import { chunk } from "@/lib/retrieval/chunker";

describe("chunker", () => {
  it("returns empty for empty input", () => {
    expect(chunk("")).toEqual([]);
  });

  it("emits a single chunk for short text", () => {
    const out = chunk("This is a short legal document with no paragraphs.");
    expect(out.length).toBe(1);
    expect(out[0].startChar).toBe(0);
  });

  it("packs paragraphs into target-sized chunks", () => {
    const para = "This is paragraph %i. ".repeat(20);
    const text = Array.from({ length: 6 }, (_, i) =>
      para.replace(/%i/g, String(i)),
    ).join("\n\n");
    const out = chunk(text, { targetChars: 600, maxChars: 900 });
    expect(out.length).toBeGreaterThan(1);
    for (const c of out) {
      expect(c.text.length).toBeLessThan(900);
    }
  });

  it("sentence-splits oversized paragraphs", () => {
    const long = Array.from(
      { length: 40 },
      (_, i) => `Sentence ${i} that is sufficiently long to take some room.`,
    ).join(" ");
    const out = chunk(long, { targetChars: 300, maxChars: 500 });
    expect(out.length).toBeGreaterThan(1);
  });

  it("provides overlap between consecutive chunks", () => {
    const text = Array.from({ length: 20 }, (_, i) => `Para ${i} content here.`).join(
      "\n\n",
    );
    const out = chunk(text, {
      targetChars: 80,
      maxChars: 120,
      overlapChars: 30,
    });
    expect(out.length).toBeGreaterThan(2);
    // Overlap: the first portion of chunk[n+1] should share some content with the tail of chunk[n].
    let sharedFound = 0;
    for (let i = 1; i < out.length; i++) {
      const prevTail = out[i - 1].text.slice(-30);
      if (prevTail && out[i].text.slice(0, 60).includes(prevTail.slice(0, 8))) {
        sharedFound++;
      }
    }
    expect(sharedFound).toBeGreaterThan(0);
  });
});
