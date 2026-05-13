import { describe, it, expect } from "vitest";
import { normalize } from "@/lib/ingestion/normalize";

describe("normalize", () => {
  it("rejoins hyphenated line breaks", () => {
    const input = "the parties shall indem-\nnify and hold harmless.";
    expect(normalize(input)).toContain("indemnify");
  });

  it("fixes OCR digit confusions only inside digit runs", () => {
    // 'O' inside digits → '0', but capital O in 'Order' is left alone.
    expect(normalize("Total: 2O25 dollars; the Order is below.")).toContain("2025");
    expect(normalize("the Order is below")).toContain("Order");
  });

  it("collapses internal whitespace but preserves paragraph breaks", () => {
    const input = "line one   has    spaces.\n\n\n\nnext para.";
    const out = normalize(input);
    expect(out).toContain("line one has spaces.");
    expect(out.match(/\n\n/g)?.length).toBe(1);
  });

  it("returns empty string for empty input", () => {
    expect(normalize("")).toBe("");
  });
});
